import {mkdir, lstat, open, rename, unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname, join} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {key as folder} from './names';

// Routine updates reach the disk this often, to spare SD cards.
const saveInterval = 300000;

export function statsFile(root: string, ip: string) {
  const key = createHash('sha256').update(ip).digest('hex').slice(0, 24);
  return join(root, folder, key + '.json');
}

async function checkDirectory(path: string) {
  if (!(await lstat(dirname(path))).isDirectory()) throw Error('Invalid diagnostics directory');
}

async function saveSnapshot(path: string, data: object) {
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  await checkDirectory(path);
  const tmp = path + '.' + randomUUID() + '.tmp';
  const file = await open(tmp, 'wx', 0o600);
  try {
    try { await file.writeFile(JSON.stringify(data)); } finally { await file.close(); }
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

export async function readSnapshot(root: string, ip: string) {
  const path = statsFile(root, ip);
  await checkDirectory(path);
  await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const stat = await file.stat();
  if (!stat.isFile() || stat.size > 4096) throw Error('Invalid diagnostics snapshot');
  const data = Buffer.alloc(4097);
  const {bytesRead} = await file.read(data);
  if (bytesRead !== stat.size) throw Error('Changed diagnostics snapshot');
  return JSON.parse(data.toString('utf8', 0, bytesRead));
}

// What the settings page shows. A running plugin saves at least this often, plus time to retry.
export async function currentStats(root: string, ip: string, interval: number) {
  const s = await readSnapshot(root, ip);
  const stale = Date.now() - Date.parse(s.timestamp) > interval + saveInterval + 75000;
  return {...s, mode: stale && s.mode !== 'Stopped' ? 'Stale' : s.mode};
}

type Event = 'poll' | 'observe' | 'quiet' | 'write' | 'failed' | 'writeFailed' | 'stopped';

export class Metrics {
  private state = {mode: 'Starting', updates: 0, failedReads: 0, failedWrites: 0, writes: 0,
    lastUpdate: '', lastError: '', lastErrorAt: '', lastMs: 0};
  private lastSave = -Infinity;
  private pending = Promise.resolve();
  private warned = false;

  constructor(private root: string | undefined, private ip: string, private warn: () => void) {}

  record(event: Event, ms?: number) {
    const s = this.state;
    const before = s.mode;
    const timestamp = new Date().toISOString();
    if (event === 'failed' || event === 'writeFailed') {
      if (event === 'failed') { s.failedReads++; s.mode = 'Offline'; }
      else s.failedWrites++;
      s.lastErrorAt = timestamp;
      s.lastError = event === 'failed' ? 'Status unavailable' : 'Write failed';
    } else if (event === 'write') s.writes++;
    else if (event === 'stopped') s.mode = 'Stopped';
    else if (event !== 'quiet') {
      s.mode = event === 'poll' ? 'Polling' : 'Live';
      s.lastUpdate = timestamp;
      s.updates++;
      if (ms != null) s.lastMs = Math.max(1, Math.round(ms));
    }
    const data = {...s, timestamp};
    const routine = before === s.mode && ['poll', 'observe', 'quiet', 'write', 'failed'].includes(event);
    if (!this.root || (routine && performance.now() - this.lastSave < saveInterval)) return;
    this.lastSave = performance.now();
    const path = statsFile(this.root, this.ip);
    this.pending = this.pending.then(() => saveSnapshot(path, data)).catch(() => {
      if (!this.warned) this.warn();
      this.warned = true;
    });
  }

  flush() { return this.pending; }
}
