// Memory report for the fog engine service's /health (fog-engine-service.ts).
//
// Node's own RSS misses most of the service: the engine pools are Python child
// processes (plus Stockfish grandchildren and analysis jobs). So the report
// adds the whole process tree from /proc and, when the host runs us in a
// cgroup (Railway containers do), the cgroup's current and peak usage, which is
// what a host bills and OOM-kills on. On a plain VM without a per-service
// cgroup the tree numbers are the ones to read. Everything is best-effort: a
// field the platform cannot answer is null, never an error.
import { readdirSync, readFileSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';

export type ProcessMemoryReport = {
  node: { rssBytes: number; maxRssBytes: number; heapUsedBytes: number };
  /** This process plus every descendant (Linux /proc); null elsewhere. */
  tree: {
    processes: number;
    rssBytes: number;
    /** Sum of each process's own high-water mark: an upper bound on the tree's peak. */
    hwmSumBytes: number;
    /** Highest tree RSS seen by any report since boot (sampled, not continuous). */
    sampledPeakRssBytes: number;
  } | null;
  cgroup: {
    currentBytes: number | null;
    peakBytes: number | null;
    limitBytes: number | null;
  } | null;
  system: { totalBytes: number; freeBytes: number };
  uptimeSeconds: number;
};

export type ProcFs = {
  listPids: () => number[];
  read: (path: string) => string | null;
};

const realProcFs: ProcFs = {
  listPids: () => {
    try {
      return readdirSync('/proc')
        .filter((name) => /^\d+$/.test(name))
        .map((name) => Number(name));
    } catch {
      return [];
    }
  },
  read: (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  },
};

let sampledPeakRssBytes = 0;

/** Parent pid from /proc/<pid>/stat. The comm field may hold spaces and parens. */
export function parentPidFromStat(stat: string): number | null {
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  const fields = stat
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  const ppid = Number(fields[1]);
  return Number.isInteger(ppid) ? ppid : null;
}

/** A `Vm*:   1234 kB` line from /proc/<pid>/status, in bytes. */
export function statusKbField(status: string, field: string): number | null {
  const match = new RegExp(`^${field}:\\s+(\\d+)\\s+kB`, 'm').exec(status);
  return match ? Number(match[1]) * 1024 : null;
}

export function descendantPids(rootPid: number, fs: ProcFs): number[] {
  const children = new Map<number, number[]>();
  for (const pid of fs.listPids()) {
    const stat = fs.read(`/proc/${pid}/stat`);
    if (!stat) continue;
    const ppid = parentPidFromStat(stat);
    if (ppid === null) continue;
    const list = children.get(ppid) ?? [];
    list.push(pid);
    children.set(ppid, list);
  }
  const out: number[] = [];
  const stack = [rootPid];
  while (stack.length > 0) {
    const pid = stack.pop()!;
    for (const child of children.get(pid) ?? []) {
      out.push(child);
      stack.push(child);
    }
  }
  return out;
}

export function treeMemory(
  rootPid: number,
  fs: ProcFs,
): { processes: number; rssBytes: number; hwmSumBytes: number } | null {
  const rootStatus = fs.read(`/proc/${rootPid}/status`);
  if (!rootStatus) return null;
  let rssBytes = 0;
  let hwmSumBytes = 0;
  let processes = 0;
  for (const pid of [rootPid, ...descendantPids(rootPid, fs)]) {
    const status = pid === rootPid ? rootStatus : fs.read(`/proc/${pid}/status`);
    if (!status) continue;
    processes += 1;
    rssBytes += statusKbField(status, 'VmRSS') ?? 0;
    hwmSumBytes += statusKbField(status, 'VmHWM') ?? 0;
  }
  return { processes, rssBytes, hwmSumBytes };
}

function readBytes(fs: ProcFs, path: string): number | null {
  const raw = fs.read(path)?.trim();
  if (!raw || raw === 'max') return null;
  const value = Number(raw);
  // cgroup v1 reports "no limit" as a huge sentinel near 2^63.
  return Number.isFinite(value) && value < 2 ** 60 ? value : null;
}

export function cgroupMemory(
  fs: ProcFs,
): { currentBytes: number | null; peakBytes: number | null; limitBytes: number | null } | null {
  // cgroup v2 first, then v1.
  const v2 = {
    currentBytes: readBytes(fs, '/sys/fs/cgroup/memory.current'),
    peakBytes: readBytes(fs, '/sys/fs/cgroup/memory.peak'),
    limitBytes: readBytes(fs, '/sys/fs/cgroup/memory.max'),
  };
  if (v2.currentBytes !== null) return v2;
  const v1 = {
    currentBytes: readBytes(fs, '/sys/fs/cgroup/memory/memory.usage_in_bytes'),
    peakBytes: readBytes(fs, '/sys/fs/cgroup/memory/memory.max_usage_in_bytes'),
    limitBytes: readBytes(fs, '/sys/fs/cgroup/memory/memory.limit_in_bytes'),
  };
  return v1.currentBytes !== null ? v1 : null;
}

export function processMemoryReport(fs: ProcFs = realProcFs): ProcessMemoryReport {
  const usage = process.memoryUsage();
  // resourceUsage().maxRSS is in kilobytes.
  const maxRssBytes = process.resourceUsage().maxRSS * 1024;
  const tree = treeMemory(process.pid, fs);
  if (tree) sampledPeakRssBytes = Math.max(sampledPeakRssBytes, tree.rssBytes);
  return {
    node: { rssBytes: usage.rss, maxRssBytes, heapUsedBytes: usage.heapUsed },
    tree: tree ? { ...tree, sampledPeakRssBytes } : null,
    cgroup: cgroupMemory(fs),
    system: { totalBytes: totalmem(), freeBytes: freemem() },
    uptimeSeconds: Math.round(process.uptime()),
  };
}
