#!/usr/bin/env node
// Restart rehearsal for releases that pause games instead of holding new ones
// (#1301). Local pairs only: it refuses any base URL that is not loopback.
//
//   node scripts/restart-resume-rehearsal.mjs setup  --base-url http://127.0.0.1:3011 --state <file>
//   node scripts/restart-resume-rehearsal.mjs notice --base-url http://127.0.0.1:3011
//   (restart the server)
//   node scripts/restart-resume-rehearsal.mjs resume --base-url http://127.0.0.1:3011 --state <file>
//
// setup:  a PvE xiangqi game as black; waits for the bot's opening, plays one
//         legal move, waits for the bot's reply, and saves the seat to --state.
//         The human is on move when it exits.
// notice: with a restart notice open, a PvP create and a resumable PvE create
//         still answer 201, and a PvE create the restart cannot resume (Fog
//         xiangqi) answers 503 server_draining. Reads /api/server-status mode.
// resume: after the restart, reconnects with the saved seat token, expects the
//         game to be playing and unpaused (the mover is back, so it resumes at
//         once), plays a legal move, and waits for the bot to answer on the new
//         process. Then resigns so the rehearsal leaves no live game.
//
// Each step prints one JSON line and exits 0 on pass, 1 on fail.

import { readFileSync, writeFileSync } from 'node:fs';
import WebSocket from 'ws';

const [step, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i += 1) {
  if (rest[i] === '--base-url') args.baseUrl = rest[++i];
  else if (rest[i] === '--state') args.state = rest[++i];
  else if (rest[i] === '--timeout-ms') args.timeoutMs = Number(rest[++i]);
}
const base = new URL(args.baseUrl ?? 'http://127.0.0.1:3011');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) {
  fail(`refusing non-local base URL ${base.href}`);
}
const timeoutMs = args.timeoutMs ?? 30_000;

function out(result) {
  console.log(JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
}
function fail(error, extra = {}) {
  out({ ok: false, step, error, ...extra });
}

async function createRoom(body) {
  const res = await fetch(new URL('/api/rooms', base), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base.origin },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

function connect(roomId, clientId, seatToken) {
  const url = new URL(base);
  url.protocol = 'ws:';
  url.searchParams.set('room', roomId);
  url.searchParams.set('client', clientId);
  const protocols = seatToken ? [`mistboard-seat.${seatToken}`] : undefined;
  return new WebSocket(url, protocols, { headers: { origin: base.origin } });
}

// Resolves with the first frame at or after index `from` that `match` accepts;
// rejects on timeout or close. Frames come from record(), whose listener runs
// first, so the newest frame is already in `frames` when onMessage fires.
function waitFor(socket, frames, match, label, from = 0) {
  return new Promise((resolve, reject) => {
    const seen = frames.slice(from).find(match);
    if (seen) return resolve(seen);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for ${label}`));
    }, timeoutMs);
    const onMessage = () => {
      const frame = frames[frames.length - 1];
      if (frames.length - 1 >= from && match(frame)) {
        cleanup();
        resolve(frame);
      }
    };
    const onClose = (code) => {
      cleanup();
      reject(new Error(`socket closed (${code}) waiting for ${label}`));
    };
    function cleanup() {
      clearTimeout(timer);
      socket.off('message', onMessage);
      socket.off('close', onClose);
    }
    socket.on('message', onMessage);
    socket.on('close', onClose);
  });
}

function record(socket) {
  const frames = [];
  socket.on('message', (raw) => {
    const frame = JSON.parse(raw.toString());
    frames.push(frame);
    if (process.env.REHEARSAL_VERBOSE === '1') {
      console.error(
        JSON.stringify({
          type: frame.type,
          event: frame.event?.type ?? null,
          paused: frame.paused ?? null,
          status: frame.state?.status ?? null,
          error: frame.error ?? frame.message ?? null,
        }),
      );
    }
  });
  return frames;
}

const blackToMove = (frame) =>
  frame.state?.status?.type === 'playing' && frame.state.status.turn === 'black';

function firstLegalMove(frame) {
  const moves = frame.state?.legalMoves;
  const move = Array.isArray(moves) ? moves[0] : null;
  if (!move?.from || !move?.to) throw new Error(`no legal move in ${JSON.stringify(moves)}`);
  return { type: 'move', from: move.from, to: move.to };
}

async function setup() {
  const created = await createRoom({ gameSpecId: 'xiangqi', mode: 'pve', preferredColor: 'black' });
  if (created.status !== 201) return fail('create refused', created);
  const roomId = created.body.roomId;
  const clientId = `rehearsal-${Date.now()}`;
  const socket = connect(roomId, clientId);
  const frames = record(socket);
  const hello = await waitFor(socket, frames, (f) => f.type === 'hello', 'hello');
  if (hello.seat !== 'black' || typeof hello.seatToken !== 'string') {
    return fail('no black seat token in hello', { seat: hello.seat });
  }
  const opening = await waitFor(
    socket,
    frames,
    (f) => blackToMove(f) && f.state.lastMove,
    'bot opening',
  );
  const sentAt = frames.length;
  socket.send(JSON.stringify(firstLegalMove(opening)));
  await waitFor(
    socket,
    frames,
    (f) => f.type === 'event-appended' && blackToMove(f),
    'bot reply before restart',
    sentAt,
  );
  socket.close();
  writeFileSync(args.state, JSON.stringify({ roomId, clientId, seatToken: hello.seatToken }));
  out({ ok: true, step, roomId, humanToMove: true });
}

async function notice() {
  const status = await (await fetch(new URL('/api/server-status', base))).json();
  if (status.restartMode !== 'resume' || status.restartPhase !== 'pending') {
    return fail('no restart notice open', {
      restartMode: status.restartMode,
      restartPhase: status.restartPhase,
    });
  }
  const pvp = await createRoom({ gameSpecId: 'xiangqi', mode: 'pvp' });
  const pve = await createRoom({ gameSpecId: 'xiangqi', mode: 'pve', preferredColor: 'black' });
  const fog = await createRoom({
    gameSpecId: 'dark-xiangqi',
    mode: 'pve',
    preferredColor: 'black',
  });
  const result = {
    restartMode: status.restartMode,
    restartAt: status.restartAt,
    pvp: pvp.status,
    resumablePve: pve.status,
    fogPve: `${fog.status} ${fog.body?.error ?? ''}`.trim(),
  };
  const ok = pvp.status === 201 && pve.status === 201 && fog.status === 503;
  out({ ok, step, ...result });
}

async function resume() {
  const saved = JSON.parse(readFileSync(args.state, 'utf8'));
  const socket = connect(saved.roomId, saved.clientId, saved.seatToken);
  const frames = record(socket);
  const hello = await waitFor(socket, frames, (f) => f.type === 'hello', 'hello after restart');
  if (hello.seat !== 'black') return fail('seat not restored', { seat: hello.seat });
  const live = await waitFor(
    socket,
    frames,
    (f) => blackToMove(f) && f.paused !== true,
    'game resumed after restart',
  );
  // The clock-resumed event itself stays server-side (the tenant visibility
  // layer sends no client event for it); the client sees paused drop to false.
  const unpausedFrame = live.type === 'event-appended' ? 'event-appended' : live.type;
  const before = frames.length;
  socket.send(JSON.stringify(firstLegalMove(live)));
  const reply = await waitFor(
    socket,
    frames,
    (f) => f.type === 'event-appended' && blackToMove(f),
    'bot reply after restart',
    before,
  );
  socket.send(JSON.stringify({ type: 'resign' }));
  await waitFor(socket, frames, (f) => f.state?.status?.type === 'finished', 'resign').catch(
    () => null,
  );
  socket.close();
  out({
    ok: true,
    step,
    roomId: saved.roomId,
    helloPaused: hello.paused === true,
    unpausedBy: unpausedFrame,
    botMovedAfterRestart: Boolean(reply.state.lastMove),
  });
}

try {
  if (step === 'setup') await setup();
  else if (step === 'notice') await notice();
  else if (step === 'resume') await resume();
  else fail('usage: setup | notice | resume');
} catch (err) {
  fail(err.message);
}
