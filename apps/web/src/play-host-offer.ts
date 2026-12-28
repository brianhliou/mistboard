import { fetchHostInfo, type HostInfo } from './correspondence-host.js';

// What the homepage knows of the Play Brian offer: one request shared by the
// button under Play a game and the offers a waiting search shows, asked again
// once it may have changed (a sign-in, or a while later).

const FRESH_MS = 60_000;

let latest: { asked: number; answer: Promise<HostInfo | null> } | null = null;

export function loadHostOffer(): Promise<HostInfo | null> {
  if (latest && Date.now() - latest.asked < FRESH_MS) return latest.answer;
  latest = { asked: Date.now(), answer: fetchHostInfo() };
  return latest.answer;
}

/** The next caller asks the server again. */
export function forgetHostOffer(): void {
  latest = null;
}
