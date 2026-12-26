import type {API, Characteristic, Logging, PlatformAccessory} from 'homebridge';
import type {Client, Values} from './client';
import {DeviceConfig, pollingMs} from './configTypes';
import {setImmediate as sameRequest} from 'node:timers/promises';
import type {Status} from './deviceTypes';
import {Metrics} from './metrics';
import {airReading, label, remainingPercent} from './readings';
import {Session} from './session';

function bindFilters(api: API, a: PlatformAccessory, retained: Set<PlatformAccessory['services'][number]>,
  online: () => boolean, failure: () => Error) {
  const {Service: S, Characteristic: C} = api.hap;
  const air = a.getService(S.AirPurifier)!;
  const filters = [
    ['fltsts0', 'flttotal0', 'Pre-filter'], ['fltsts1', 'flttotal1', 'HEPA filter'],
    ['fltsts2', 'flttotal2', 'Active carbon filter'], ['wicksts', 'wicktotal', 'Wick filter']
  ] as const;
  return filters.map(([key, total, name]) => {
    const service = a.getServiceById(S.FilterMaintenance, name) ?? a.addService(S.FilterMaintenance, name, name);
    retained.add(service);
    air.addLinkedService(service);
    let percent: number | undefined;
    let life = service.testCharacteristic(C.FilterLifeLevel) ? service.getCharacteristic(C.FilterLifeLevel) : undefined;
    const readLife = () => {
      if (!online() || percent == null) throw failure();
      return percent;
    };
    life?.onGet(readLife);
    const indicator = service.getCharacteristic(C.FilterChangeIndication);
    let known = false;
    indicator.onGet(() => {
      if (!online() || !known) throw failure();
      return indicator.value;
    });
    return (data: Status) => {
      const hours = data[key];
      known = typeof hours === 'number' && Number.isFinite(hours) && hours >= 0;
      percent = remainingPercent(hours, data[total]);
      if (percent != null) {
        life ??= service.getCharacteristic(C.FilterLifeLevel).onGet(readLife);
        life.updateValue(percent);
      }
      if (known) indicator.updateValue(Number(hours === 0));
    };
  });
}

// Version 3 scenes saved humidity as 25, 50, 75 or 100. Zero turned humidification off.
function humidityTarget(value: number) {
  const legacy = new Map([[25, 40], [75, 60], [100, 70]]).get(value);
  return legacy ?? Math.min(70, Math.max(40, Math.round(value / 10) * 10));
}

export function bindPurifier(api: API, log: Logging, a: PlatformAccessory, d: DeviceConfig, client: Client, timeout: number) {
  const {Service: S, Characteristic: C} = api.hap;
  const info = a.getService(S.AccessoryInformation)!;
  const air = a.getService(S.AirPurifier) ?? a.addService(S.AirPurifier, d.name);
  const humidity = a.getService(S.HumiditySensor) ?? new S.HumiditySensor('Humidity', 'Humidity');
  const quality = a.getService(S.AirQualitySensor) ?? a.addService(S.AirQualitySensor, 'Air quality', 'Air quality');
  const humidifier = a.getService(S.HumidifierDehumidifier)
    ?? new S.HumidifierDehumidifier('Humidifier', 'Humidifier');
  // Humidity controls join the accessory only once the purifier reports them.
  const retained = new Set([info, air, humidity, quality, humidifier]);
  const failure = () => new api.hap.HapStatusError(api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  let online = false;
  const filterServices = d.filters ? bindFilters(api, a, retained, () => online, failure) : [];
  for (const service of [...a.services]) {
    if (!retained.has(service)) {
      air.removeLinkedService(service);
      a.removeService(service);
    }
  }
  a.category = api.hap.Categories.AIR_PURIFIER;
  air.setPrimaryService(true);
  info.setCharacteristic(C.Manufacturer, 'Philips').setCharacteristic(C.SerialNumber, a.context.serial);

  const levels = d.sleep_speed ? ['s', '1', '2', '3', 't'] : ['1', '2', '3', 't'];
  const step = 100 / levels.length;
  const interval = pollingMs(d.polling);
  const active = air.getCharacteristic(C.Active);
  const current = air.getCharacteristic(C.CurrentAirPurifierState);
  const target = air.getCharacteristic(C.TargetAirPurifierState);
  const lock = air.getCharacteristic(C.LockPhysicalControls);
  const humidityLock = humidifier.getCharacteristic(C.LockPhysicalControls);
  const speed = air.getCharacteristic(C.RotationSpeed).setProps({minStep: step});
  const rh = humidity.getCharacteristic(C.CurrentRelativeHumidity);
  const rating = quality.getCharacteristic(C.AirQuality);
  const pm25 = quality.getCharacteristic(C.PM2_5Density);
  const enabled = humidifier.getCharacteristic(C.Active);
  const state = humidifier.getCharacteristic(C.CurrentHumidifierDehumidifierState);
  const measured = humidifier.getCharacteristic(C.CurrentRelativeHumidity);
  const water = humidifier.getCharacteristic(C.WaterLevel);
  const threshold = humidifier.getCharacteristic(C.RelativeHumidityHumidifierThreshold);
  const humidifyOnly = C.TargetHumidifierDehumidifierState.HUMIDIFIER;
  humidifier.getCharacteristic(C.TargetHumidifierDehumidifierState)
    .updateValue(humidifyOnly).setProps({validValues: [humidifyOnly]});
  const targets = [40, 50, 60, 70];
  if (!targets.includes(Number(threshold.value))) threshold.updateValue(40);
  // Accept the version 3 range. A narrower one makes HomeKit reject its saved scenes.
  threshold.setProps({minValue: 0, maxValue: 100, minStep: 5});

  // Never serve HomeKit defaults or stale readings for absent sensor fields.
  const available = new Set<Characteristic>();
  for (const field of [active, current, target, speed, rh, measured, rating, pm25, enabled, state, water, threshold, lock, humidityLock]) {
    field.onGet(() => {
      if (!online || !available.has(field) || field.value == null) throw failure();
      return field.value;
    });
  }
  const report = (field: Characteristic, value: number) => {
    available.add(field);
    field.updateValue(value);
  };
  const optional = [
    {key: 'hasHumidity', service: humidity, missing: 0, reported: (s: Status) => Number.isFinite(s.rh)},
    {key: 'hasHumidifier', service: humidifier, missing: 0,
      reported: (s: Status) => s.func === 'PH' || Number.isFinite(s.rhset) || Number.isFinite(s.wl)}
  ];
  const updateServices = (s: Status) => {
    let changed = false;
    for (const item of optional) {
      const attached = a.services.includes(item.service);
      if (item.reported(s)) {
        a.context[item.key] = true;
        if (!attached) { a.addService(item.service); changed = true; }
      } else if (attached && !a.context[item.key] && Number(s.pwr) === 1 && ++item.missing >= 3) {
        // Left over from an earlier version. One incomplete reading must not break scenes.
        a.removeService(item.service);
        changed = true;
      }
    }
    if (changed) api.updatePlatformAccessories([a]);
  };
  let poweredSince: number | undefined;
  let lastSpeed: number | undefined;
  const metadata = (s: Status) => {
    const model = label(s.modelid);
    const firmware = label(s.swversion) ?? label(s.version);
    const hardware = label(s.hwversion);
    const serial = label(s.serialNumber) ?? label(s.serial);
    if (model) {
      info.updateCharacteristic(C.Model, model);
    }
    if (firmware) info.updateCharacteristic(C.FirmwareRevision, firmware);
    if (hardware) info.updateCharacteristic(C.HardwareRevision, hardware);
    if (serial) {
      a.context.serial = serial;
      info.updateCharacteristic(C.SerialNumber, serial);
    }
  };
  const sensor = (service: typeof humidity, valid: boolean, fault: boolean) => {
    service.updateCharacteristic(C.StatusActive, valid).updateCharacteristic(C.StatusFault, Number(fault));
  };
  const updateQuality = (s: Status) => {
    const reading = airReading(s);
    const warming = poweredSince != null && performance.now() - poweredSince < 30000;
    if (reading.pm25 != null) report(pm25, reading.pm25);
    report(rating, reading.rating);
    const missing = !reading.rating && Number(s.pwr) === 1 && !warming;
    sensor(quality, reading.rating !== 0, reading.fault || missing);
  };
  const unavailable = () => {
    online = false;
    sensor(humidity, false, false);
    sensor(quality, false, false);
  };
  unavailable();
  const metrics = new Metrics(api.user?.storagePath(), d.ip,
    () => log.warn(d.name + ': diagnostics storage unavailable'));
  const session = new Session(client, {
    metadata,
    metrics,
    interval, timeout, observe: d.observe !== false, filters: !!d.filters,
    debug: message => log.debug?.(d.name + ': ' + message),
    offline: () => {
      unavailable();
      log.warn(d.name + ': status unavailable, retrying');
    },
    reportFilters: data => filterServices.forEach(update => update(data)),
    report: s => {
      const power = Number(s.pwr);
      if (!power) poweredSince = undefined;
      else poweredSince ??= performance.now();
      available.clear();
      report(active, power);
      report(current, power ? C.CurrentAirPurifierState.PURIFYING_AIR : C.CurrentAirPurifierState.INACTIVE);
      if (s.cl != null) {
        report(lock, Number(s.cl));
        report(humidityLock, Number(s.cl));
      }
      if (s.mode) report(target, Number(s.mode === 'P'));
      const om = String(s.om);
      const level = om === 's' ? 0 : levels.indexOf(om);
      if (level >= 0) lastSpeed = (level + 1) * step;
      // Automatic modes can report a speed outside the slider. Keep the last one, or the lowest.
      if (!power || s.om != null) report(speed, power ? lastSpeed ?? step : 0);
      metadata(s);
      const humidityValue = s.rh ?? NaN;
      const setpoint = s.rhset ?? NaN;
      const validHumidity = humidityValue >= 0 && humidityValue <= 100;
      sensor(humidity, validHumidity, !validHumidity && (power === 1 || s.rh != null));
      if (validHumidity) {
        report(rh, humidityValue);
        report(measured, humidityValue);
      }
      if (targets.includes(setpoint)) report(threshold, setpoint);
      updateQuality(s);
      if (s.wl != null && s.wl >= 0 && s.wl <= 100) report(water, s.wl > 0 ? 100 : 0);
      if (!power || s.func === 'PH' || s.func === 'P') {
        const on = power === 1 && s.func === 'PH';
        const idle = s.wl === 0 || (validHumidity && targets.includes(setpoint) && humidityValue >= setpoint);
        const H = C.CurrentHumidifierDehumidifierState;
        report(enabled, Number(on));
        report(state, !on ? H.INACTIVE : idle ? H.IDLE : H.HUMIDIFYING);
      }
      updateServices(s);
      online = true;
    }
  });
  // A failed command says nothing about the readings. The follow-up read decides availability.
  const write = (values: Values) => session.write(values).catch(() => {
    log.warn(d.name + ': command failed or timed out');
    throw failure();
  });
  enabled.onSet(value => write(value ? {pwr: '1', func: 'PH'} : {func: 'P'}));
  threshold.onSet(value => {
    return write(value ? {rhset: humidityTarget(Number(value))} : {func: 'P'});
  });
  // Scenes send every saved control at once. A saved speed must not undo Auto or On.
  let autoAt = -Infinity;
  let onAt = -Infinity;
  const justNow = (time: number) => performance.now() - time < 500;
  active.onSet(value => {
    onAt = value ? performance.now() : -Infinity;
    return write({pwr: value ? '1' : '0'});
  });
  for (const [source, other] of [[lock, humidityLock], [humidityLock, lock]]) {
    source.onSet(async value => {
      await write({cl: Boolean(value)});
      other.updateValue(Number(value));
    });
  }
  target.onSet(value => {
    autoAt = value ? performance.now() : -Infinity;
    return write({mode: value ? 'P' : d.allergic_func ? 'A' : 'M'});
  });
  speed.onSet(async value => {
    // Let the other controls in the same HomeKit request arrive before turning off.
    if (!value) await sameRequest();
    if (justNow(autoAt) || (!value && justNow(onAt))) return;
    if (!value) return write({pwr: '0'});
    const om = levels[Math.ceil(Number(value) / step) - 1];
    // Both the AC2729 and AC3829 use a separate mode for sleep.
    return write({mode: om === 's' ? 'S' : 'M', om});
  });
  session.start();
  return () => session.stop();
}
