const {HomebridgePluginUiServer} = require('@homebridge/plugin-ui-utils');
const {readFile} = require('node:fs/promises');
const {protocols} = require('../dist/client');
const {pollingMs, validDevices} = require('../dist/configTypes');
const {readSnapshot} = require('../dist/metrics');
const {validateStatus, airReading} = require('../dist/readings');

async function stats(root, device) {
  if (!root) return null;
  try {
    const s = await readSnapshot(root, device.ip);
    const stale = Date.now() - Date.parse(s.timestamp) > pollingMs(device.polling) + 75000;
    return {mode: stale && s.mode !== 'Stopped' ? 'Stale' : s.mode, updates: s.updates,
      failedReads: s.failedReads, failedWrites: s.failedWrites, writes: s.writes,
      lastUpdate: s.lastUpdate, lastError: s.lastError, lastErrorAt: s.lastErrorAt,
      reconnects: s.reconnects, fallbacks: s.fallbacks, lastMs: s.lastMs, p95Ms: s.p95Ms};
  } catch { return null; }
}

async function check(device, detect) {
  const configured = device.protocol === 'http_legacy' ? 'http' : device.protocol || 'http';
  const candidates = new Set([configured]);
  if (detect) {
    for (const protocol of ['coap', 'http', 'plain_coap']) candidates.add(protocol);
  }
  for (const protocol of candidates) {
    const start = performance.now();
    try {
      const client = protocols.get(protocol)(device.ip, 3500);
      const s = validateStatus(await client.status());
      return {protocol, ms: Math.round(performance.now() - start), model: s.modelid, firmware: s.swversion || s.version,
        power: Number(s.pwr), humidity: s.rh >= 0 && s.rh <= 100 ? s.rh : undefined,
        target: [40,50,60,70].includes(s.rhset) ? s.rhset : undefined, pm25: airReading(s).pm25,
        index: Number.isInteger(s.iaql) && s.iaql >= 1 && s.iaql <= 12 ? s.iaql : undefined};
    } catch { /* Never return device payloads or transport exceptions to the UI. */ }
  }
  return {error: 'No valid Philips response. Check power, address and protocol.'};
}

class Diagnostics extends HomebridgePluginUiServer {
  #checking = new Set();

  constructor() {
    super();
    this.onRequest('/devices', async () => (await this.devices()).map(({name, protocol}) =>
      ({name, protocol: protocol || 'http'})));
    this.onRequest('/stats', async () => Promise.all((await this.devices()).map(d => stats(this.homebridgeStoragePath, d))));
    this.onRequest('/check', async ({index, detect}) => {
      // Only a saved device index can select a target.
      const device = Number.isInteger(index) && (await this.devices())[index];
      if (!device) return {error: 'Check the saved device configuration first.'};
      if (this.#checking.has(device.ip) || this.#checking.size >= 4) return {error: 'Check in progress. Try again shortly.'};
      this.#checking.add(device.ip);
      try { return await check(device, detect === true); }
      finally { this.#checking.delete(device.ip); }
    });
    this.ready();
  }

  async devices() {
    try {
      const config = JSON.parse(await readFile(this.homebridgeConfigPath, 'utf8'));
      const devices = config.platforms?.find(p => p.platform === 'philipsAirNew')?.devices ?? [];
      if (Array.isArray(devices) && validDevices(devices)) return devices;
    } catch { /* Keep Homebridge config contents out of IPC errors. */ }
    throw Error('Cannot load saved purifier settings.');
  }
}
new Diagnostics();
