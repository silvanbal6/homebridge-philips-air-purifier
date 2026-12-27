export const humidityTargets = [40, 50, 60, 70];
const between = (min: number, max: number) => (v: unknown): v is number => typeof v === 'number' && v >= min && v <= max;
const validPm25 = between(0, 1000);
const validIndex = (v: unknown): v is number => between(1, 12)(v) && Number.isInteger(v);
// Every reading the plugin uses, with the values that make sense.
const numbers = {
  rh: between(0, 100), wl: between(0, 100), pm25: validPm25, iaql: validIndex,
  rhset: (v: unknown) => humidityTargets.includes(v as number),
  steps: (v: unknown) => between(0, 12)(v) && Number.isInteger(v),
  manualOnly: (v: unknown) => v === 1,
  fltsts0: Number.isFinite, fltsts1: Number.isFinite, fltsts2: Number.isFinite, wicksts: Number.isFinite,
  flttotal0: Number.isFinite, flttotal1: Number.isFinite, flttotal2: Number.isFinite, wicktotal: Number.isFinite
};
const texts = ['mode', 'func', 'modelid', 'version', 'swversion', 'serial', 'serialNumber', 'hwversion'] as const;

export type Status = Partial<Record<keyof typeof numbers, number> & Record<typeof texts[number], string>
  & {pwr: string | number, om: string | number, cl: boolean | number}>;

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
export function readFields(input: unknown): Status {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid status');
  const raw = input as Record<string, unknown>;
  const status: Status = {};
  if (raw.cl === 0 || raw.cl === 1 || typeof raw.cl === 'boolean') status.cl = raw.cl;
  if (typeof raw.om === 'number' || typeof raw.om === 'string') status.om = raw.om;
  for (const key of texts) {
    const value = label(raw[key]);
    if (value) status[key] = value;
  }
  for (const [key, valid] of Object.entries(numbers) as Array<[keyof typeof numbers, (v: unknown) => boolean]>) {
    // NaN marks a reading that is present but unusable.
    if (raw[key] != null) status[key] = valid(raw[key]) ? raw[key] as number : NaN;
  }
  return status;
}

export function validateStatus(input: unknown): Status {
  const status = readFields(input);
  const {pwr} = input as Status;
  if (pwr !== 0 && pwr !== 1 && pwr !== '0' && pwr !== '1') throw Error('Invalid power state');
  return {pwr, ...status};
}
