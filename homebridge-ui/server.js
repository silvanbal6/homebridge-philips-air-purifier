const {HomebridgePluginUiServer} = require('@homebridge/plugin-ui-utils');
const {readFile} = require('node:fs/promises');
const {protocols} = require('../dist/client');
const {pollingMs, protocolOf, validDevices} = require('../dist/configTypes');
const {platform} = require('../dist/names');
const {readSnapshot, saveInterval} = require('../dist/metrics');
const {validateStatus, airReading} = require('../dist/readings');

const usable = value => Number.isFinite(value) ? value : undefined;

async function stats(root, device) {
  if (!root) return null;
  try {
    const s = await readSnapshot(root, device.ip);
    const stale = Date.now() - Date.parse(s.timestamp) > pollingMs(device.polling) + saveInterval + 75000;
    return {...s, mode: stale && s.mode !== 'Stopped' ? 'Stale' : s.mode};
  } catch { return null; }
}

async function check(device, detect) {
  const candidates = new Set([protocolOf(device)]);
  if (detect) {
    for (const protocol of ['coap', 'http', 'plain_coap']) candidates.add(protocol);
  }
  for (const protocol of candidates) {
    const start = performance.now();
    try {
      const client = protocols.get(protocol)(device.ip, 3500);
      const s = validateStatus(await client.status());
      return {protocol, ms: Math.round(performance.now() - start), model: s.modelid, firmware: s.swversion || s.version,
        power: Number(s.pwr), humidity: usable(s.rh),
        target: usable(s.rhset), pm25: airReading(s).pm25,
        index: usable(s.iaql)};
    } catch { /* Never return device payloads or transport exceptions to the UI. */ }
  }
  return {error: 'No valid Philips response. Check power, address and protocol.'};
}

class Diagnostics extends HomebridgePluginUiServer {
  #checking = new Set();

  constructor() {
    super();
    this.onRequest('/devices', async () => (await this.devices()).map(d =>
      ({name: d.name, protocol: protocolOf(d)})));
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
      const devices = config.platforms?.find(p => p.platform === platform)?.devices ?? [];
      if (Array.isArray(devices) && validDevices(devices)) return devices;
    } catch { /* Keep Homebridge config contents out of IPC errors. */ }
    throw Error('Cannot load saved purifier settings.');
  }
}
new Diagnostics();
