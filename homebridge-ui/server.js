const {HomebridgePluginUiServer} = require('@homebridge/plugin-ui-utils');
const {readFile} = require('node:fs/promises');
const {protocols} = require('../dist/client');
const {pollingMs, protocolOf, validDevices} = require('../dist/configTypes');
const {findPurifiers} = require('../dist/find');
const {platform} = require('../dist/names');
const {currentStats} = require('../dist/metrics');
const {validateStatus, airReading, readFields} = require('../dist/readings');
const {translate} = require('../dist/models');
const {modelReport} = require('../dist/report');
const {version} = require('../package.json');

const unknown = () => ({});
const usable = value => Number.isFinite(value) ? value : undefined;

// Try the saved protocol, then the others, until one gives a usable answer.
async function tryProtocols(device, use) {
  const candidates = new Set([protocolOf(device), ...protocols.keys()]);
  for (const protocol of candidates) {
    const start = performance.now();
    try {
      const client = protocols.get(protocol)(device.ip);
      const raw = await client.status(AbortSignal.timeout(3500));
      return await use(raw, protocol, Math.round(performance.now() - start), client);
    } catch { /* Never return raw device payloads or transport exceptions to the UI. */ }
  }
  return {error: 'No answer. Check that the purifier has power and that the IP address is right.'};
}

const check = async (raw, protocol, ms, client) => {
  const s = validateStatus(translate(raw));
  // Over HTTP, only the firmware details name the model.
  const details = s.modelid ? s : await client.firmware?.(AbortSignal.timeout(3500)).then(readFields).catch(unknown) ?? {};
  return {protocol, ms, version, model: details.modelid, firmware: details.swversion ?? details.version, readOnly: s.steps === 0,
    power: Number(s.pwr), humidity: usable(s.rh), pm25: airReading(s).pm25, index: usable(s.iaql)};
};
const report = (raw, protocol) => ({report: modelReport(raw, protocol, version)});

class Diagnostics extends HomebridgePluginUiServer {
  #checking = new Set();
  #finding;

  constructor() {
    super();
    this.onRequest('/stats', async () => Promise.all((await this.devices()).map(d =>
      // Without statistics yet, the page shows that it is waiting.
      currentStats(this.homebridgeStoragePath, d.ip, pollingMs(d.polling)).catch(() => null))));
    this.onRequest('/check', ({index}) => this.probe(index, check));
    this.onRequest('/report', ({index}) => this.probe(index, report));
    // The page cannot choose what is searched. A second request joins the search that is running.
    this.onRequest('/find', () => this.#finding ??= this.find().finally(() => { this.#finding = undefined; }));
    this.ready();
  }

  async find() {
    const saved = await this.devices().catch(() => []);
    return findPurifiers(saved.map(d => d.ip));
  }

  async probe(index, use) {
    // Only a saved device index can select a target.
    const device = Number.isInteger(index) && (await this.devices())[index];
    if (!device) return {error: 'Save this purifier first.'};
    if (this.#checking.has(device.ip) || this.#checking.size >= 4) return {error: 'Check in progress. Try again shortly.'};
    this.#checking.add(device.ip);
    try { return await tryProtocols(device, use); }
    finally { this.#checking.delete(device.ip); }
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
