import type {Status} from './deviceTypes';

export const humidityTargets = [40, 50, 60, 70];
const between = (min: number, max: number) => (v: unknown): v is number => typeof v === 'number' && v >= min && v <= max;
const validPm25 = between(0, 1000);
const validIndex = (v: unknown): v is number => between(1, 12)(v) && Number.isInteger(v);
const ranges = new Map<string, (v: unknown) => boolean>([
  ['rh', between(0, 100)], ['wl', between(0, 100)], ['pm25', validPm25], ['iaql', validIndex],
  ['steps', v => between(0, 10)(v) && Number.isInteger(v)],
  ['rhset', v => humidityTargets.includes(v as number)]
]);

// AC2729 manual p. 6 (PM2.5), AC3829 manual p. 9 (IAI fallback).
// Both scales use HomeKit Good, Fair, Inferior and Poor.
export function airReading({iaql, pm25}: Status) {
  if (validPm25(pm25)) {
    const rating = pm25 <= 12 ? 2 : pm25 <= 35 ? 3 : pm25 <= 55 ? 4 : 5;
    return {rating, pm25, fault: false};
  }
  return {
    rating: validIndex(iaql) ? 1 + Math.ceil(iaql / 3) : 0,
    pm25: undefined,
    fault: pm25 != null || (iaql != null && !validIndex(iaql))
  };
}

export function remainingPercent(hours?: number, total?: number) {
  if (hours == null || total == null || !Number.isFinite(hours) || !Number.isFinite(total)
      || total <= 0 || hours < 0 || hours > total) return undefined;
  return hours === 0 ? 0 : Math.max(1, Math.round(100 * hours / total));
}

export function label(value: unknown) {
  if (typeof value !== 'string') return;
  const clean = value.trim();
  if (clean && Buffer.byteLength(clean) <= 64 && !/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(value)) return clean;
}

// Copy only supported scalar fields. Neither UI responses nor HomeKit updates
// should retain nested device objects, credentials or other unused data.
export function validateStatus(input: unknown): Status {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid status');
  const raw = input as Record<string, unknown>;
  const pwr = raw.pwr;
  if (pwr !== 0 && pwr !== 1 && pwr !== '0' && pwr !== '1') throw Error('Invalid power state');
  const status: Status = {pwr};
  if (raw.cl === 0 || raw.cl === 1 || typeof raw.cl === 'boolean') status.cl = raw.cl;
  if (typeof raw.om === 'number' || typeof raw.om === 'string') status.om = raw.om;
  for (const key of ['mode','func','modelid','version','swversion','serial','serialNumber','hwversion'] as const) {
    const value = label(raw[key]);
    if (value) status[key] = value;
  }
  for (const key of ['rh','rhset','pm25','iaql','wl','fltsts0','fltsts1','fltsts2','wicksts',
    'flttotal0','flttotal1','flttotal2','wicktotal','steps'] as const) {
    const value = raw[key];
    // NaN marks a reading that is present but unusable.
    if (value != null) status[key] = (ranges.get(key) ?? Number.isFinite)(value) ? value as number : NaN;
  }
  return status;
}
