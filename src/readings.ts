import type {Status} from './deviceTypes';

// AC2729 manual p. 6 (PM2.5), AC3829 manual p. 9 (IAI fallback).
// Both scales use HomeKit Good, Fair, Inferior and Poor.
export function airReading({iaql, pm25}: Status) {
  if (pm25 != null && Number.isFinite(pm25) && pm25 >= 0 && pm25 <= 1000) {
    const rating = pm25 <= 12 ? 2 : pm25 <= 35 ? 3 : pm25 <= 55 ? 4 : 5;
    return {rating, pm25, fault: false};
  }
  const validIndex = iaql != null && Number.isInteger(iaql) && iaql >= 1 && iaql <= 12;
  return {
    rating: validIndex ? 1 + Math.ceil(iaql / 3) : 0,
    pm25: undefined,
    fault: pm25 != null || (iaql != null && !validIndex)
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
    'flttotal0','flttotal1','flttotal2','wicktotal'] as const) {
    const value = raw[key];
    if (value != null) status[key] = typeof value === 'number' && Number.isFinite(value) ? value : NaN;
  }
  return status;
}
