import {boundedChannel, channel} from 'node:diagnostics_channel';
import {createHistogram} from 'node:perf_hooks';
import {mkdir, lstat, open, rename, unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname, join} from 'node:path';
import {createHash, randomUUID} from 'node:crypto';

const spans = boundedChannel?.('homebridge-philips-air-new.applyStatus');
export function applyStatus(fn: () => void) {
  // Scope only synchronous HomeKit work. No device payload is attached.
  const scope = spans?.hasSubscribers ? spans.withScope({}) : undefined;
  try { fn(); } finally { scope?.[Symbol.dispose](); }
}

const temporal = (globalThis as typeof globalThis & {
  Temporal?: {Now: {instant(): {toString(): string}}}
}).Temporal;
const events = channel('homebridge-philips-air-new.connection');
export function statsFile(root: string, ip: string) {
  const key = createHash('sha256').update(ip).digest('hex').slice(0, 24);
  return join(root, 'homebridge-philips-air-new', key + '.json');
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

type Event = 'poll' | 'observe' | 'push' | 'write' | 'failed' | 'fallback' | 'writeFailed' | 'stopped';

export class Metrics {
  private latency = createHistogram();
  private state = {mode: 'Starting', updates: 0, failedReads: 0, failedWrites: 0, writes: 0,
    reconnects: 0, fallbacks: 0, lastUpdate: '', lastError: '', lastErrorAt: '', lastMs: 0};
  private lastSave = -Infinity;
  private pending = Promise.resolve();
  private warned = false;

  constructor(private root: string | undefined, private ip: string, private warn: () => void) {}

  record(event: Event, ms?: number) {
    const s = this.state;
    const before = s.mode;
    const stamp = temporal?.Now.instant().toString() ?? new Date().toISOString();
    if (event === 'failed' || event === 'writeFailed') {
      if (event === 'failed') { s.failedReads++; s.mode = 'Offline'; }
      else s.failedWrites++;
      s.lastErrorAt = stamp;
      s.lastError = event === 'failed' ? 'Status unavailable' : 'Write failed';
    } else if (event === 'write') s.writes++;
    else if (event === 'fallback') s.fallbacks++;
    else if (event === 'stopped') s.mode = 'Stopped';
    else {
      if (before === 'Offline') s.reconnects++;
      s.mode = event === 'poll' ? 'Polling' : 'Live';
      s.lastUpdate = stamp;
      s.updates++;
      if (ms != null) {
        s.lastMs = Math.max(1, Math.round(ms));
        this.latency.record(s.lastMs);
      }
    }
    const data = {...s, p95Ms: this.latency.count ? this.latency.percentile(95) : 0,
      timestamp: stamp};
    if (events.hasSubscribers) events.publish({event, ...data});
    if (!this.root || (before === s.mode && event === 'push' && performance.now() - this.lastSave < 10000)) return;
    this.lastSave = performance.now();
    const path = statsFile(this.root, this.ip);
    this.pending = this.pending.then(() => saveSnapshot(path, data)).catch(() => {
      if (!this.warned) this.warn();
      this.warned = true;
    });
  }

  flush() { return this.pending; }
}
