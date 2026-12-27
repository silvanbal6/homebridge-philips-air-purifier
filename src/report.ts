// A report helps to add new models. It may end up in public, so show values only
// when they describe how the purifier works, and just the type of anything else.
const readable = new Set(['modelid', 'D01-05', 'D01S05', 'swversion', 'version', 'hwversion', 'D01-21', 'D01S12',
  'pwr', 'mode', 'om', 'func']);

// D01 holds names and identity.
const identity = /^D01|id$|serial|mac|ssid|key|token|secret|pass|name|address|^ip/i;

function describe(key: string, value: unknown) {
  if (identity.test(key) && !readable.has(key)) return 'hidden';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') return Math.abs(value) < 100000 ? String(value) : 'large number, hidden';
  if (typeof value !== 'string') return Array.isArray(value) ? 'list, hidden' : value === null ? 'empty' : 'object, hidden';
  // Codes starting with D03 are controls and sensors.
  const shown = (readable.has(key) || /^D03/.test(key)) && /^[\w ./+-]{0,32}$/.test(value);
  return shown ? '"' + value + '"' : 'text of ' + value.length + ' characters, hidden';
}

export function modelReport(raw: unknown, protocol: string, version: string) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid status');
  const fields = Object.entries(raw).filter(([key]) => /^[A-Za-z][\w-]{0,31}$/.test(key))
    .sort(([a], [b]) => a < b ? -1 : 1).slice(0, 200);
  return ['Philips Air model report', 'Plugin: ' + version, 'Protocol: ' + protocol, '',
    ...fields.map(([key, value]) => key + ': ' + describe(key, value))].join('\n');
}
