// The lease store over S3 through the AWS CLI (v2.22+ for conditional puts).
// The Mac passes profile 'compute'; the box passes none and uses its
// instance profile. Same interface as lib/memory-store.mjs.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export function awsArgs({ profile, region }, args) {
  return [
    ...(profile ? ['--profile', profile] : []),
    ...(region ? ['--region', region] : []),
    ...args,
  ];
}

export async function aws(opts, args, { maxBuffer = 256 * 1024 * 1024 } = {}) {
  const { stdout } = await run('aws', awsArgs(opts, args), { maxBuffer });
  return stdout;
}

function isPreconditionFailure(error) {
  const text = `${error.stderr ?? ''}${error.message ?? ''}`;
  return /PreconditionFailed|\(412\)|ConditionalRequestConflict|\(409\)/.test(text);
}

function isMissing(error) {
  const text = `${error.stderr ?? ''}${error.message ?? ''}`;
  return /NoSuchKey|\(404\)|Not Found/.test(text);
}

export function s3Store({ bucket, profile, region }) {
  const opts = { profile, region };
  const scratch = mkdtempSync(join(tmpdir(), 'aws-mine-s3-'));
  let n = 0;
  const bodyFile = (body) => {
    n += 1;
    const path = join(scratch, `body-${n}`);
    writeFileSync(path, body);
    return path;
  };
  const putObject = async (key, body, extra) => {
    const path = bodyFile(body);
    try {
      const out = await aws(opts, [
        's3api',
        'put-object',
        '--bucket',
        bucket,
        '--key',
        key,
        '--body',
        path,
        ...extra,
        '--output',
        'json',
      ]);
      return { ok: true, etag: JSON.parse(out).ETag };
    } catch (error) {
      if (extra.length && isPreconditionFailure(error)) return { ok: false };
      throw error;
    } finally {
      rmSync(path, { force: true });
    }
  };
  return {
    async list(prefix) {
      const out = await aws(opts, [
        's3api',
        'list-objects-v2',
        '--bucket',
        bucket,
        '--prefix',
        prefix,
        '--output',
        'json',
      ]);
      const contents = out.trim() ? (JSON.parse(out).Contents ?? []) : [];
      return contents.map((o) => ({
        key: o.Key,
        etag: o.ETag,
        size: o.Size,
        lastModified: new Date(o.LastModified),
      }));
    },
    async get(key) {
      try {
        return await aws(opts, ['s3', 'cp', `s3://${bucket}/${key}`, '-']);
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    put: (key, body) => putObject(key, body, []),
    putIfAbsent: (key, body) => putObject(key, body, ['--if-none-match', '*']),
    putIfMatch: (key, body, etag) => putObject(key, body, ['--if-match', etag]),
    close() {
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
