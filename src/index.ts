import type {API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig} from 'homebridge';
import {bindPurifier} from './purifier';
import {protocols} from './client';
import {adapt} from './models';
import {DeviceConfig, protocolOf, validDevices} from './configTypes';
import {platform, plugin} from './names';

class PhilipsAir implements DynamicPlatformPlugin {
  private cached = new Map<string, PlatformAccessory>();
  private stops: Array<() => void> = [];

  constructor(private log: Logging, private config: PlatformConfig, private api: API) {
    api.on('didFinishLaunching', () => this.launch());
    api.on('shutdown', () => {
      for (const stop of this.stops) stop();
    });
  }

  configureAccessory(accessory: PlatformAccessory) {
    this.cached.set(accessory.UUID, accessory);
  }

  // Keep accessories for when the settings are fixed, but do not pretend that they work.
  private disable(accessory: PlatformAccessory) {
    const {Service: S, Characteristic: C, HapStatusError, HAPStatus} = this.api.hap;
    const fail = () => { throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE); };
    for (const service of accessory.services) {
      if (service.UUID === S.AccessoryInformation.UUID) continue;
      for (const field of service.characteristics) {
        if (field.UUID !== C.Name.UUID && field.UUID !== C.ConfiguredName.UUID) field.onGet(fail).onSet(fail);
      }
    }
  }

  private launch() {
    const devices = (this.config.devices ?? []) as DeviceConfig[];
    const timeout = Math.round(Math.min(60, Math.max(1, Number(this.config.timeout_seconds) || 5)) * 1000);
    if (!Array.isArray(devices) || !validDevices(devices)) {
      this.log.error('Invalid purifier settings or duplicate IP or stable ID. Check plugin settings.');
      for (const accessory of this.cached.values()) this.disable(accessory);
      return;
    }
    const ids = new Set(devices.map(d => d.id).filter(Boolean));
    const saved = [...this.cached.values()];
    const occupied = new Set(this.cached.keys());
    for (const device of devices) {
      const cached = (device.id && saved.find(a => a.context.stableId === device.id)) ||
        saved.find(a => a.context.ip === device.ip && !ids.has(a.context.stableId));
      // The original plugin uses the plain address. A prefix lets both run on one bridge.
      let id = cached?.UUID ?? this.api.hap.uuid.generate(plugin + ':' + (device.id || device.ip));
      // A purifier that moved may still own the UUID generated from this address.
      for (let n = 1; !cached && occupied.has(id); n++) {
        id = this.api.hap.uuid.generate(plugin + ':' + device.ip + ':' + n);
      }
      occupied.add(id);
      this.cached.delete(id);
      const client = adapt(protocols.get(protocolOf(device))!(device.ip, timeout));
      const accessory = cached ?? new this.api.platformAccessory(device.name, id, this.api.hap.Categories.AIR_PURIFIER);
      accessory.context.stableId = device.id || accessory.context.stableId;
      accessory.context.ip = device.ip;
      accessory.context.serial ??= device.ip;
      this.stops.push(bindPurifier(this.api, this.log, accessory, device, client, timeout));
      if (!cached) this.api.registerPlatformAccessories(plugin, platform, [accessory]);
      else this.api.updatePlatformAccessories([accessory]);
    }
    if (this.cached.size) this.api.unregisterPlatformAccessories(plugin, platform, [...this.cached.values()]);
  }
}

export = (api: API) => api.registerPlatform(plugin, platform, PhilipsAir);
