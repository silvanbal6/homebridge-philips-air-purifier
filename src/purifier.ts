import type {API, Characteristic, Logging, PlatformAccessory} from 'homebridge';
import type {Client} from './client';
import {commands, type Intent} from './commands';
import {clamp, DeviceConfig, pollingMs} from './configTypes';
import {setImmediate as sameRequest} from 'node:timers/promises';
import {Metrics} from './metrics';
import {airReading, humidityTargets, remainingPercent, type Status} from './readings';
import {Session} from './session';

const filterFields = [
  ['fltsts0', 'flttotal0', 'Pre-filter'], ['fltsts1', 'flttotal1', 'HEPA filter'],
  ['fltsts2', 'flttotal2', 'Active carbon filter'], ['wicksts', 'wicktotal', 'Wick filter']
] as const;

export function bindPurifier(api: API, log: Logging, a: PlatformAccessory, d: DeviceConfig, client: Client, timeout: number) {
  const {Service: S, Characteristic: C} = api.hap;
  const info = a.getService(S.AccessoryInformation)!;
  const air = a.getService(S.AirPurifier) ?? a.addService(S.AirPurifier, d.name);
  const quality = a.getService(S.AirQualitySensor) ?? a.addService(S.AirQualitySensor, 'Air quality', 'Air quality');
  // These join the accessory only once the purifier reports them.
  const humidity = a.getService(S.HumiditySensor) ?? new S.HumiditySensor('Humidity', 'Humidity');
  const humidifier = a.getService(S.HumidifierDehumidifier)
    ?? new S.HumidifierDehumidifier('Humidifier', 'Humidifier');
  // Other HomeKit apps show every filter. Apple Home shows only one for each purifier, so an extra
  // indicator, the only linked one, reports the filter that needs attention first.
  const filters = !d.filters ? [] : filterFields.map(([hours, total, name]) =>
    ({hours, total, name, service: a.getServiceById(S.FilterMaintenance, name) ?? new S.FilterMaintenance(name, name)}));
  const filter = d.filters ? a.getServiceById(S.FilterMaintenance, 'Filter') ?? new S.FilterMaintenance('Most urgent filter', 'Filter')
    : undefined;
  const filterServices = [...filters.map(f => f.service), ...filter ? [filter] : []];
  // Without this, apps such as Eve call every filter "Filter Maintenance". Keep a name someone chose.
  const nameFilter = (service: typeof air, name: string) => {
    if (service.testCharacteristic(C.ConfiguredName)) return;
    service.addCharacteristic(C.ConfiguredName).updateValue(name);
  };
  for (const {service, name} of filters) nameFilter(service, name);
  if (filter) nameFilter(filter, 'Most urgent filter');
  const retained = new Set([info, air, humidity, quality, humidifier, ...filterServices]);
  for (const service of [...a.services]) {
    if (!retained.has(service)) {
      air.removeLinkedService(service);
      a.removeService(service);
    }
  }
  a.category = api.hap.Categories.AIR_PURIFIER;
  air.setPrimaryService(true);
  info.setCharacteristic(C.Manufacturer, 'Philips').setCharacteristic(C.SerialNumber, a.context.serial);

  // Many models have their own number of fan speeds, always including sleep.
  let levels: string[];
  let step: number;
  const setSteps = (count?: number) => {
    levels = count ? Array.from({length: count}, (_, i) => String(i + 1))
      : d.sleep_speed ? ['s', '1', '2', '3', 't'] : ['1', '2', '3', 't'];
    // Whole percentages, so the highest step can end just below 100%.
    step = Math.floor(100 / levels.length);
    air.getCharacteristic(C.RotationSpeed).setProps({minStep: step});
  };
  const interval = pollingMs(d.polling);
  const active = air.getCharacteristic(C.Active);
  const current = air.getCharacteristic(C.CurrentAirPurifierState);
  const target = air.getCharacteristic(C.TargetAirPurifierState);
  const setControls = () => {
    setSteps(a.context.steps);
    target.setProps({validValues: a.context.manualOnly ? [0] : [0, 1]});
  };
  setControls();
  // Like the services above, the child lock joins only once it is reported.
  const locks = [air, humidifier].map(service => ({service, field: service.testCharacteristic(C.LockPhysicalControls)
    ? service.getCharacteristic(C.LockPhysicalControls) : new C.LockPhysicalControls()}));
  const [lock, humidityLock] = locks.map(l => l.field);
  const speed = air.getCharacteristic(C.RotationSpeed);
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
  if (!humidityTargets.includes(Number(threshold.value))) threshold.updateValue(humidityTargets[0]);
  // Apple Home draws the bar as value / (max - min), so a range that starts at 40 runs off the screen.
  // Keep the full range. Targets the purifier does not have go to the nearest one it has.
  threshold.setProps({minValue: 0, maxValue: 100, minStep: 10});

  // Never serve HomeKit defaults or stale readings for absent sensor fields.
  let online = false;
  const failure = () => new api.hap.HapStatusError(api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  const available = new Set<Characteristic>();
  const availableFilters = new Set<Characteristic>();
  const gate = (field: Characteristic, known: Set<Characteristic>) => field.onGet(() => {
    if (!online || !known.has(field) || field.value == null) throw failure();
    return field.value;
  });
  for (const field of [active, current, target, speed, rh, measured, rating, pm25, enabled, state, water, threshold, lock, humidityLock]) {
    gate(field, available);
  }
  if (filter && a.services.includes(filter)) air.addLinkedService(filter);
  for (const service of filterServices) {
    gate(service.getCharacteristic(C.FilterChangeIndication), availableFilters);
    if (service.testCharacteristic(C.FilterLifeLevel)) gate(service.getCharacteristic(C.FilterLifeLevel), availableFilters);
  }
  const report = (field: Characteristic, value: number, known = available) => {
    known.add(field);
    field.updateValue(value);
  };

  // An incomplete reading must not remove controls and break scenes. They go only
  // when a different model answers and its next reading does not include them.
  const unconfirmed = new Set<typeof air>();
  const show = (services: Array<[typeof air, boolean]>, changed = false) => {
    for (const [service, reported] of services) {
      const attached = a.services.includes(service);
      if (reported && !attached) {
        a.addService(service);
        if (service === filter) air.addLinkedService(service);
        changed = true;
      } else if (!reported && attached && unconfirmed.has(service)) {
        air.removeLinkedService(service);
        a.removeService(service);
        changed = true;
      }
      unconfirmed.delete(service);
    }
    if (changed) api.updatePlatformAccessories([a]);
  };
  let due: string[] = [];
  const reportFilter = (service: typeof air, empty: boolean, percent?: number) => {
    report(service.getCharacteristic(C.FilterChangeIndication), Number(empty), availableFilters);
    if (percent != null) report(gate(service.getCharacteristic(C.FilterLifeLevel), availableFilters), percent, availableFilters);
  };
  const reportFilters = (data: Status) => {
    availableFilters.clear();
    // A failed or partial read says nothing about which filters exist.
    if (!filter || !filters.some(f => data[f.hours] != null)) return;
    const known = filters.filter(f => data[f.hours]! >= 0)
      .map(f => ({...f, empty: data[f.hours] === 0, percent: remainingPercent(data[f.hours], data[f.total])}));
    for (const f of known) reportFilter(f.service, f.empty, f.percent);
    show(filters.map(({service}) => [service, known.some(f => f.service === service)]));
    const empty = known.filter(f => f.empty).map(f => f.name);
    // Apple Home does not say which filter it means, so the log does.
    for (const name of empty) if (!due.includes(name)) log.warn(d.name + ': ' + name + ' needs attention');
    due = empty;
    const percents = known.map(f => f.percent).filter(p => p != null);
    if (known.length) {
      reportFilter(filter, empty.length > 0, empty.length ? 0 : percents.length ? Math.min(...percents) : undefined);
      // Apple Home has shown the last filter in the list, so keep this one there.
      const last = a.services.findLast(service => service.UUID === S.FilterMaintenance.UUID);
      if (last !== filter && a.services.includes(filter)) a.removeService(filter);
    }
    show([[filter, known.length > 0]]);
  };
  let poweredSince: number | undefined;
  let lastSpeed: number | undefined;
  let readOnly = false;
  const metadata = (s: Status) => {
    const model = s.modelid;
    const firmware = s.swversion ?? s.version;
    const hardware = s.hwversion;
    const serial = s.serialNumber ?? s.serial;
    if (model) {
      if (a.context.model && a.context.model !== model) {
        for (const service of [humidity, humidifier, ...filterServices]) unconfirmed.add(service);
      }
      a.context.model = model;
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
    reportFilters,
    report: s => {
      const power = Number(s.pwr);
      if (!power) poweredSince = undefined;
      else poweredSince ??= performance.now();
      available.clear();
      let changed = false;
      if (s.steps !== a.context.steps || s.manualOnly !== a.context.manualOnly) {
        a.context.steps = s.steps;
        a.context.manualOnly = s.manualOnly;
        setControls();
        lastSpeed = undefined;
        changed = true;
      }
      if (s.steps === 0 && !readOnly) {
        log.warn(d.name + ': ' + (s.modelid ?? 'this model') + ' is not supported yet, so only its readings are shown. '
          + 'Create a model report in the plugin settings to help add it.');
      }
      readOnly = s.steps === 0;
      report(active, power);
      report(current, power ? C.CurrentAirPurifierState.PURIFYING_AIR : C.CurrentAirPurifierState.INACTIVE);
      if (s.cl != null) {
        for (const {service, field} of locks) {
          if (!service.testCharacteristic(C.LockPhysicalControls)) {
            service.addCharacteristic(field);
            changed = true;
          }
          report(field, Number(s.cl));
        }
      }
      if (s.mode) report(target, Number(s.mode === 'P'));
      const om = String(s.om);
      const level = om === 's' ? 0 : levels.indexOf(om);
      if (level >= 0) lastSpeed = (level + 1) * step;
      // Automatic modes can report a speed outside the slider. Keep the last one, or the lowest.
      if (!power || s.om != null) report(speed, power ? lastSpeed ?? step : 0);
      metadata(s);
      // validateStatus turns values outside their range into NaN.
      const humidityValue = s.rh ?? NaN;
      const setpoint = s.rhset ?? NaN;
      const validHumidity = Number.isFinite(humidityValue);
      sensor(humidity, validHumidity, !validHumidity && (power === 1 || s.rh != null));
      if (validHumidity) {
        report(rh, humidityValue);
        report(measured, humidityValue);
      }
      if (Number.isFinite(setpoint)) report(threshold, setpoint);
      updateQuality(s);
      if (Number.isFinite(s.wl)) report(water, s.wl ? 100 : 0);
      if (!power || s.func === 'PH' || s.func === 'P') {
        const on = power === 1 && s.func === 'PH';
        const idle = s.wl === 0 || humidityValue >= setpoint;
        const H = C.CurrentHumidifierDehumidifierState;
        report(enabled, Number(on));
        report(state, !on ? H.INACTIVE : idle ? H.IDLE : H.HUMIDIFYING);
      }
      show([[humidity, validHumidity], [humidifier, s.func === 'PH' || s.rhset != null || s.wl != null]], changed);
      online = true;
    }
  });

  // Collect every control in one HomeKit request, then decide what to send.
  let batch: {intent: Intent; done: Promise<void>} | undefined;
  const send = async () => {
    await sameRequest();
    const {intent} = batch!;
    batch = undefined;
    if (readOnly) throw new api.hap.HapStatusError(api.hap.HAPStatus.READ_ONLY_CHARACTERISTIC);
    try {
      await Promise.all(commands(intent, levels, d.allergic_func ? 'A' : 'M').map(values => session.write(values)));
    } catch {
      // This says nothing about the readings. The follow-up read decides availability.
      log.warn(d.name + ': command failed or timed out');
      throw failure();
    }
  };
  const request = (change: Intent) => {
    batch ??= {intent: {}, done: send()};
    Object.assign(batch.intent, change);
    return batch.done;
  };
  active.onSet(value => request({on: Boolean(value)}));
  target.onSet(value => request({auto: Boolean(value)}));
  speed.onSet(value => request({speed: Number(value)}));
  enabled.onSet(value => request({humidify: Boolean(value)}));
  threshold.onSet(value => request({humidityTarget: clamp(Math.round(Number(value) / 10) * 10, humidityTargets[0], humidityTargets.at(-1)!)}));
  for (const [source, other] of [[lock, humidityLock], [humidityLock, lock]]) {
    source.onSet(async value => {
      await request({lock: Boolean(value)});
      other.updateValue(Number(value));
    });
  }
  session.start();
  return () => session.stop();
}
