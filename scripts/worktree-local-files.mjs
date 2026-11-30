import { existsSync, lstatSync, mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';

const AGENTS_SKIP_ENTRIES = new Set(['worktrees']);

function existsOrSymlink(filePath) {
  try {
    lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

function linkIfPresent(sourcePath, targetPath) {
  if (!existsSync(sourcePath)) return false;
  if (!existsOrSymlink(targetPath)) symlinkSync(sourcePath, targetPath);
  return true;
}

function linkAgentsDir(sourceRoot, targetRoot) {
  const sourceAgents = path.join(sourceRoot, '.agents');
  if (!existsSync(sourceAgents)) return false;

  const entries = readdirSync(sourceAgents).filter((name) => !AGENTS_SKIP_ENTRIES.has(name));
  if (entries.length === 0) return false;

  const targetAgents = path.join(targetRoot, '.agents');
  mkdirSync(targetAgents, { recursive: true });
  for (const name of entries) {
    const src = path.join(sourceAgents, name);
    const dst = path.join(targetAgents, name);
    if (!existsOrSymlink(dst)) symlinkSync(src, dst);
  }
  return true;
}

export function installWorktreeInstructionLinks({ sourceRoot, targetRoot }) {
  const sourceClaude = path.join(sourceRoot, 'CLAUDE.md');
  const sourceClaudeLocal = path.join(sourceRoot, 'CLAUDE.local.md');
  const sourceGemini = path.join(sourceRoot, 'GEMINI.md');

  let installed = false;

  if (existsSync(sourceClaude)) {
    const targetClaude = path.join(targetRoot, 'CLAUDE.md');
    const targetAgents = path.join(targetRoot, 'AGENTS.md');
    if (!existsOrSymlink(targetClaude)) symlinkSync(sourceClaude, targetClaude);
    if (!existsOrSymlink(targetAgents)) symlinkSync('CLAUDE.md', targetAgents);
    installed = true;
  }

  if (linkIfPresent(sourceClaudeLocal, path.join(targetRoot, 'CLAUDE.local.md'))) {
    installed = true;
  }
  if (linkIfPresent(sourceGemini, path.join(targetRoot, 'GEMINI.md'))) {
    installed = true;
  }
  if (linkAgentsDir(sourceRoot, targetRoot)) {
    installed = true;
  }

  if (!installed) return { installed: false, reason: 'source_missing' };
  return { installed: true };
}
