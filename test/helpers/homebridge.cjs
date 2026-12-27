const {EventEmitter} = require('node:events');
const {setImmediate: settle} = require('node:timers/promises');
const hap = require('@homebridge/hap-nodejs');
const {PlatformAccessory} = require('../../node_modules/homebridge/dist/platformAccessory.js');
const {protocols} = require('../../dist/client');

// Starts the plugin with a fake client in place of every network protocol.
async function launch(t, {devices = [{name: 'Air', ip: '192.168.1.9'}], client, cached}) {
  const originals = [...protocols];
  if (client) for (const name of protocols.keys()) protocols.set(name, client);
  const result = {accessories: [], removed: [], updates: [], warnings: [], errors: []};
  let Platform;
  const api = Object.assign(new EventEmitter(), {hap, platformAccessory: PlatformAccessory,
    registerPlatform: (_, name, ctor) => { Platform = ctor; },
    registerPlatformAccessories: (_, name, list) => result.accessories.push(...list),
    unregisterPlatformAccessories: (_, name, list) => result.removed.push(...list),
    updatePlatformAccessories: list => result.updates.push(...list)});
  require('../../dist')(api);
  const platform = new Platform({warn: m => result.warnings.push(m), error: m => result.errors.push(m)}, {devices}, api);
  if (cached) {
    platform.configureAccessory(cached);
    result.accessories.push(cached);
  }
  api.emit('didFinishLaunching');
  result.stop = () => {
    api.emit('shutdown');
    for (const [name, create] of originals) protocols.set(name, create);
  };
  t.after(result.stop);
  await settle();
  return result;
}

// What Homebridge does with an accessory between two starts.
function restart(accessory) {
  Object.assign(accessory, {_associatedPlugin: 'homebridge-philips-air-purifier', _associatedPlatform: 'philipsAirPurifier'});
  return PlatformAccessory.deserialize(JSON.parse(JSON.stringify(PlatformAccessory.serialize(accessory))));
}

module.exports = {hap, launch, PlatformAccessory, restart};
