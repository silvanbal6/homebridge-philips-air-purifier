import type {API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig} from 'homebridge';
import {bindPurifier} from './purifier';
import {protocols} from './client';
import {DeviceConfig, validDevices} from './configTypes';

const plugin = 'homebridge-philips-air';
const platform = 'philipsAir';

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

  private launch() {
    if (!Array.isArray(this.config.devices)) return;
    const devices = this.config.devices as DeviceConfig[];
    const timeout = Math.round(Math.min(60, Math.max(1, Number(this.config.timeout_seconds) || 5)) * 1000);
    if (!validDevices(devices)) {
      this.log.error('Invalid purifier settings or duplicate IP or stable ID. Check plugin settings.');
      return;
    }
    const ids = new Set(devices.map(d => d.id).filter(Boolean));
    const saved = [...this.cached.values()];
    const occupied = new Set(this.cached.keys());
    for (const device of devices) {
      const legacy = this.api.hap.uuid.generate(device.ip);
      const matched = device.id && saved.find(a => a.context.stableId === device.id);
      const cached = matched || saved.find(a => (!a.context.stableId || !ids.has(a.context.stableId)) &&
        (a.context.ip ? a.context.ip === device.ip : a.UUID === legacy));
      let id = cached?.UUID ?? (device.id ? this.api.hap.uuid.generate(plugin + ':' + device.id) : legacy);
      // A migrated purifier may still own the UUID originally generated from this IP.
      for (let n = 1; !cached && occupied.has(id); n++) {
        id = this.api.hap.uuid.generate(plugin + ':' + device.ip + ':' + n);
      }
      occupied.add(id);
      this.cached.delete(id);
      const create = protocols.get(device.protocol || 'http')!;
      const client = create(device.ip, timeout);
      const accessory = cached ?? new this.api.platformAccessory(device.name, id, this.api.hap.Categories.AIR_PURIFIER);
      accessory.context.stableId = device.id || accessory.context.stableId;
      accessory.context.ip = device.ip;
      accessory.context.serial ??= device.ip;
      delete accessory.context.key;
      delete accessory.context.reportedModel;
      this.stops.push(bindPurifier(this.api, this.log, accessory, device, client, timeout));
      if (!cached) this.api.registerPlatformAccessories(plugin, platform, [accessory]);
      else this.api.updatePlatformAccessories([accessory]);
    }
    if (this.cached.size) this.api.unregisterPlatformAccessories(plugin, platform, [...this.cached.values()]);
  }
}

export = (api: API) => api.registerPlatform(plugin, platform, PhilipsAir);
