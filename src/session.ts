import {readFields, validateStatus, type Status} from './readings';
import {setTimeout as delay} from 'node:timers/promises';
import type {Client, Values} from './client';
import type {Metrics} from './metrics';

interface Options {
  metrics?: Metrics;
  metadata?(data: Status): void;
  interval: number;
  timeout: number;
  observe: boolean;
  filters: boolean;
  report(status: Status): void;
  reportFilters(status: Status): void;
  offline(): void;
  debug(message: string): void;
}

// A brief outage keeps the last readings. Report offline after this many failed reads in a row.
const offlineAfter = 3;
// Firewalls can close a connection that is silent for two minutes, so check it sooner.
const longestSilence = 60000;

// One active exchange per device. A write interrupts background reads, never another write.
export class Session {
  private timer?: NodeJS.Timeout;
  private read?: AbortController;
  private shutdown = new AbortController();
  private queue = Promise.resolve();
  private failures = 0;
  private observeAfter = 0;
  private firmwareDue = 0;
  private filtersDue = 0;
  private queued = 0;
  private pending?: {values: Values; promise: Promise<void>};

  constructor(private client: Client, private options: Options) {}

  stop() {
    clearTimeout(this.timer);
    this.shutdown.abort();
    this.options.metrics?.record('stopped');
    this.read?.abort();
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    if (!this.shutdown.signal.aborted) this.timer = setTimeout(() => this.start(), ms);
  }

  private publish(s: Status, signal: AbortSignal) {
    const o = this.options;
    signal.throwIfAborted();
    const status = validateStatus(s);
    o.report(status);
    if (o.filters && !this.client.filters) o.reportFilters(status);
    if (this.failures) o.debug('Connection restored');
    this.failures = 0;
  }

  private async observe(signal: AbortSignal) {
    const o = this.options;
    const start = performance.now();
    let first = true;
    const stale = new AbortController();
    const active = AbortSignal.any([signal, stale.signal]);
    let watchdog: NodeJS.Timeout | undefined;
    let round = 0;
    // Silence only means that nothing changed, as long as the purifier still answers.
    const watch = (ms: number) => {
      const current = ++round;
      clearTimeout(watchdog);
      watchdog = setTimeout(async () => {
        const ok = await this.client.check?.(AbortSignal.any([active, AbortSignal.timeout(o.timeout)]))
          .then(() => true, () => false);
        if (current !== round) return; // An update arrived in the meantime, or the observation ended.
        if (!ok) return stale.abort();
        o.debug('No new status, but the purifier still answers');
        o.metrics?.record('quiet');
        if (this.failures < offlineAfter) this.failures = 0;
        watch(silence);
      }, ms);
    };
    const silence = Math.min(o.interval, longestSilence);
    watch(o.timeout);
    try {
      for await (const s of this.client.observe!(active)) {
        this.publish(s, signal);
        o.metrics?.record('observe', first ? performance.now() - start : undefined);
        first = false;
        watch(silence);
      }
    } catch {
      // A closed or unsupported observation falls back to one-shot reads.
    } finally {
      round++;
      clearTimeout(watchdog);
    }
    if (stale.signal.aborted && !signal.aborted) throw Error('No answer during live updates');
  }

  private async refreshDetails(signal: AbortSignal, deadline: () => AbortSignal) {
    const o = this.options;
    if (o.metadata && this.client.firmware && Date.now() >= this.firmwareDue) {
      try {
        const metadata = readFields(await this.client.firmware(deadline()));
        signal.throwIfAborted();
        o.metadata(metadata);
        this.firmwareDue = Date.now() + 86400000;
      } catch {
        if (signal.aborted) return;
        this.firmwareDue = Date.now() + 3600000;
        o.debug('Firmware information unavailable');
      }
    }
    if (o.filters && this.client.filters && Date.now() >= this.filtersDue) {
      try {
        const data = readFields(await this.client.filters(deadline()));
        signal.throwIfAborted();
        o.reportFilters(data);
        this.filtersDue = Date.now() + 3600000;
      } catch {
        if (signal.aborted) return;
        this.filtersDue = Date.now() + 300000;
        o.reportFilters({});
        o.debug('Filter readings unavailable');
      }
    }
  }

  start() {
    const controller = this.read = new AbortController();
    this.queue = this.queue.then(async () => {
      const {signal} = controller;
      if (signal.aborted || this.shutdown.signal.aborted) return;
      const o = this.options;
      const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(o.timeout)]);
      try {
        if (o.observe && this.client.observe && Date.now() >= this.observeAfter) {
          await this.observe(signal);
          if (signal.aborted) return;
          this.observeAfter = Date.now() + 300000;
          o.debug('Live updates unavailable, polling for five minutes');
        }
        const start = performance.now();
        this.publish(await this.client.status(deadline()), signal);
        o.metrics?.record('poll', performance.now() - start);
        await this.refreshDetails(signal, deadline);
        if (!signal.aborted) this.schedule(o.interval);
      } catch (error) {
        if (signal.aborted) return;
        o.debug('Status read failed: ' + error);
        // A quiet purifier answers a poll only at its next update, so listen again instead.
        this.observeAfter = 0;
        o.metrics?.record('failed');
        if (++this.failures === offlineAfter) o.offline();
        this.schedule(Math.min(o.interval, 5000 * 2 ** Math.min(this.failures - 1, 6)));
      }
    });
  }

  write(values: Values): Promise<void> {
    if (this.shutdown.signal.aborted) return Promise.reject(Error('Session stopped'));
    const slider = 'om' in values ? 'om' : 'rhset' in values ? 'rhset' : undefined;
    if (slider && this.pending && slider in this.pending.values) {
      this.pending.values = values;
      return this.pending.promise;
    }
    if (this.queued >= 12) return Promise.reject(Error('Command queue full'));
    this.queued++;
    clearTimeout(this.timer);
    this.read?.abort();
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(this.options.timeout)]);
    const batch = {values, promise: Promise.resolve()};
    this.pending = batch;
    batch.promise = this.queue.then(async () => {
      try {
        if (slider) await delay(90, undefined, {signal});
        if (this.pending === batch) this.pending = undefined;
        signal.throwIfAborted();
        await this.client.write(batch.values, signal);
        this.options.metrics?.record('write');
      } catch (error) {
        if (!this.shutdown.signal.aborted) this.options.metrics?.record('writeFailed');
        throw error;
      } finally {
        if (this.pending === batch) this.pending = undefined;
        if (--this.queued === 0) this.schedule(1000);
      }
    });
    this.queue = batch.promise.catch(() => {});
    return batch.promise;
  }
}
