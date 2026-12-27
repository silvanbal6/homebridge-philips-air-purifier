import {isIPv4} from 'node:net';
import {protocols} from './client';
import {label} from './readings';

export type DeviceConfig = {
  name: string;
  ip: string;
  id?: string;
  filters?: boolean;
  observe?: boolean;
  protocol?: string;
  sleep_speed?: boolean;
  allergic_func?: boolean;
  polling?: number;
};

// Only saved, directly addressed unicast devices. Reject unspecified,
// link-local (including metadata endpoints), multicast and reserved ranges.
export function deviceAddress(ip: unknown): ip is string {
  if (typeof ip !== 'string' || !isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return a > 0 && a < 224 && !(a === 169 && b === 254);
}

// Settings copied from the original plugin can still say http_legacy.
export const protocolOf = ({protocol}: {protocol?: string}) => !protocol || protocol === 'http_legacy' ? 'http' : protocol;

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const pollingMs = (seconds?: number) => clamp(Number(seconds) || 60, 10, 3600) * 1000;
export const timeoutMs = (seconds?: number) => Math.round(clamp(Number(seconds) || 30, 1, 60) * 1000);

// Reject the whole list before mutating the accessory cache.
export function validDevices(devices: DeviceConfig[]) {
  const ips = new Set<string>();
  const ids = new Set<string>();
  return devices.every(d => {
    if (!d || !label(d.name) || !deviceAddress(d.ip) ||
        ips.has(d.ip) || !protocols.has(protocolOf(d))) return false;
    if (d.id != null && d.id !== '') {
      if (typeof d.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(d.id) || ids.has(d.id)) return false;
      ids.add(d.id);
    }
    ips.add(d.ip);
    return [d.filters, d.observe, d.sleep_speed, d.allergic_func].every(v => v == null || typeof v === 'boolean');
  });
}
