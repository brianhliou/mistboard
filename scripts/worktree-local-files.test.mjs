import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { installWorktreeInstructionLinks } from './worktree-local-files.mjs';

test('new worktrees receive Claude and Codex instruction links', () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'mistboard-worktree-links-'));
  const sourceRoot = path.join(tempRoot, 'source');
  const targetRoot = path.join(tempRoot, 'target');
  mkdirSync(sourceRoot);
  mkdirSync(targetRoot);
  writeFileSync(path.join(sourceRoot, 'CLAUDE.md'), '# local instructions\n');

  try {
    assert.deepEqual(installWorktreeInstructionLinks({ sourceRoot, targetRoot }), {
      installed: true,
    });
    assert.equal(
      readlinkSync(path.join(targetRoot, 'CLAUDE.md')),
      path.join(sourceRoot, 'CLAUDE.md'),
    );
    assert.equal(readlinkSync(path.join(targetRoot, 'AGENTS.md')), 'CLAUDE.md');
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('new worktrees also link CLAUDE.local.md, GEMINI.md, and .agents entries without worktrees cycle', () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'mistboard-worktree-links-'));
  const sourceRoot = path.join(tempRoot, 'source');
  const targetRoot = path.join(sourceRoot, '.agents', 'worktrees', 'task-a');
  mkdirSync(path.join(sourceRoot, '.agents', 'rules'), { recursive: true });
  mkdirSync(path.join(sourceRoot, '.agents', 'skills'), { recursive: true });
  mkdirSync(targetRoot, { recursive: true });
  writeFileSync(path.join(sourceRoot, 'CLAUDE.md'), '# claude\n');
  writeFileSync(path.join(sourceRoot, 'CLAUDE.local.md'), '# lessons\n');
  writeFileSync(path.join(sourceRoot, 'GEMINI.md'), '# gemini\n');
  writeFileSync(path.join(sourceRoot, '.agents', 'hooks.json'), '{}\n');

  try {
    assert.deepEqual(installWorktreeInstructionLinks({ sourceRoot, targetRoot }), {
      installed: true,
    });
    assert.equal(
      readlinkSync(path.join(targetRoot, 'CLAUDE.local.md')),
      path.join(sourceRoot, 'CLAUDE.local.md'),
    );
    assert.equal(
      readlinkSync(path.join(targetRoot, 'GEMINI.md')),
      path.join(sourceRoot, 'GEMINI.md'),
    );
    assert.equal(
      readlinkSync(path.join(targetRoot, '.agents', 'rules')),
      path.join(sourceRoot, '.agents', 'rules'),
    );
    assert.equal(
      readlinkSync(path.join(targetRoot, '.agents', 'skills')),
      path.join(sourceRoot, '.agents', 'skills'),
    );
    assert.equal(
      readlinkSync(path.join(targetRoot, '.agents', 'hooks.json')),
      path.join(sourceRoot, '.agents', 'hooks.json'),
    );
    assert.equal(existsSync(path.join(targetRoot, '.agents', 'worktrees')), false);

    // Re-running is idempotent.
    assert.deepEqual(installWorktreeInstructionLinks({ sourceRoot, targetRoot }), {
      installed: true,
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('returns source_missing when no local agent instructions exist', () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'mistboard-worktree-links-'));
  const sourceRoot = path.join(tempRoot, 'source');
  const targetRoot = path.join(tempRoot, 'target');
  mkdirSync(sourceRoot);
  mkdirSync(targetRoot);

  try {
    assert.deepEqual(installWorktreeInstructionLinks({ sourceRoot, targetRoot }), {
      installed: false,
      reason: 'source_missing',
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
