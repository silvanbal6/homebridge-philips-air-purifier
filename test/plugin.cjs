const test = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate: settle} = require('node:timers/promises');
const {encrypt, decrypt} = require('../dist/encryptedCoap');
const clients = require('../dist/client');
const {hap, launch, PlatformAccessory} = require('./helpers/homebridge.cjs');
const {coapPurifier, host, httpPurifier} = require('./helpers/purifier.cjs');
const {Service: S, Characteristic: C} = hap;
const signal = () => AbortSignal.timeout(1500);

for (const protocol of ['plain', 'encrypted']) {
  test(protocol + ' CoAP reads status and sends a command', async t => {
    let desired;
    const {port} = await coapPurifier(t, (path, {payload}, send) => {
      if (path === 'sync') return send('00000001');
      if (path === 'status') {
        const body = JSON.stringify({state: {reported: {pwr: '1'}}});
        return send(protocol === 'encrypted' ? encrypt('00000002', body) : body, [{name: 'Observe', value: Buffer.from([1])}]);
      }
      const data = protocol === 'encrypted' ? decrypt(payload.toString()) : payload.toString();
      desired = JSON.parse(data).state.desired;
      send('{"status":"success"}');
    });
    const client = clients[protocol](host, port);
    assert.deepEqual(await client.status(signal()), {pwr: '1'});
    await client.write({pwr: '0'}, signal());
    assert.equal(desired.pwr, '0');
    if (client.observe) {
      const stream = client.observe(signal());
      assert.deepEqual((await stream.next()).value, {pwr: '1'});
      await stream.return();
    }
  });
}

test('HomeKit keeps devices independent and recovers after a failed write', async t => {
  const writes = [];
  // Settings of the original plugin that this one no longer has are ignored.
  const devices = [1,2].map(n => ({name: 'Air', ip: '192.168.1.' + n, temperature_sensor: true,
    sleep_speed: true, humidifier: true, light_control: true, humidity_sensor: true}));
  const {accessories} = await launch(t, {devices, client: ip => ({
    status: async () => ({pwr: '1', om: ip.split('.').pop(), mode: 'P', rh: 45, rhset: 50}),
    write: async values => {
      writes.push({ip, values});
      if (writes.length === 1) throw Error('offline');
    }
  })});
  for (const a of accessories) {
    assert.deepEqual(a.services.map(s => s.UUID).sort(), [S.AccessoryInformation.UUID, S.AirPurifier.UUID,
    S.HumiditySensor.UUID, S.AirQualitySensor.UUID, S.HumidifierDehumidifier.UUID].sort());
    assert.equal(a.category, hap.Categories.AIR_PURIFIER);
  }
  assert.deepEqual(accessories.map(a => a.getService(S.AirPurifier).getCharacteristic(C.RotationSpeed).value), [40,60]);
  const air = accessories[0].getService(S.AirPurifier);
  await assert.rejects(air.getCharacteristic(C.Active).handleSetRequest(0));
  await air.getCharacteristic(C.RotationSpeed).handleSetRequest(20);
  assert.deepEqual(writes[1], {ip: devices[0].ip, values: {mode: 'S', om: 's'}});
});

test('HTTP session reads status and encrypts writes', async t => {
  const purifier = httpPurifier(t);
  const client = clients.http(host);
  assert.deepEqual(await client.status(signal()), {pwr: '1'});
  await client.write({pwr:'0'}, signal());
  assert.deepEqual(purifier.commands, ['AA{"pwr":"0"}']);
  // A command that interrupts a read keeps the key.
  await assert.rejects(client.status(AbortSignal.abort()));
  await client.write({pwr:'1'}, signal());
  assert.equal(purifier.exchanges, 1);
});

for (const beta of [1, 2]) test('cached accessory ' + beta + ' and humidity controls', async t => {
  const ip = '192.168.1.12';
  const cached = new PlatformAccessory('Philips', hap.uuid.generate('homebridge-philips-air-purifier:' + ip));
  cached.context.ip = ip;
  const purifier = cached.addService(S.AirPurifier, 'Philips');
  if (beta === 1) for (const type of [S.Lightbulb, S.Switch, S.FilterMaintenance, S.AirQualitySensor,
    S.HumidifierDehumidifier, S.HumiditySensor, S.TemperatureSensor]) {
    cached.addService(type, 'Old', type.UUID);
  }
  let reads = 0;
  const writes = [];
  t.mock.timers.enable({apis: ['setTimeout']});
  const {updates, stop} = await launch(t, {cached, devices: [{ip, name: 'Philips', light_control: true, humidifier: true}], client: () => ({
    status: async () => {
      if (++reads === 1) throw Error('offline');
      if (reads === 2) return {pwr: '1', mode: 'P', om: '2', cl: true, rh: 47, rhset: 50, func: 'PH', wl: 1, iaql: 7, pm25: 14};
      return {pwr: '1', cl: true, rh: 120, rhset: 50, func: 'PH', wl: 0, iaql: beta === 1 ? 12 : 99};
    },
    write: async values => { writes.push(values); }
  })});
  assert.equal(updates[0], cached);
  assert.equal(cached.getService(S.AirPurifier), purifier);
  assert.equal(purifier.isPrimaryService, true);
  const services = () => cached.services.map(s => s.UUID).sort();
  const complete = [S.AccessoryInformation.UUID, S.AirPurifier.UUID,
    S.HumiditySensor.UUID, S.AirQualitySensor.UUID, S.HumidifierDehumidifier.UUID].sort();
  // Cached controls stay while the purifier is offline. New ones wait for a reading.
  assert.deepEqual(services(), beta === 1 ? complete
    : [S.AccessoryInformation.UUID, S.AirPurifier.UUID, S.AirQualitySensor.UUID].sort());
  const active = purifier.getCharacteristic(C.Active);
  await assert.rejects(active.handleGetRequest());
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(await active.handleGetRequest(), 1);
  assert.deepEqual(services(), complete);
  assert.deepEqual(writes, []);
  const humidifier = cached.getService(S.HumidifierDehumidifier);
  const get = (service, field) => service.getCharacteristic(field).handleGetRequest();
  const quality = cached.getService(S.AirQualitySensor);
  assert.equal(await get(quality, C.PM2_5Density), 14);
  assert.equal(await get(quality, C.AirQuality), 3);
  assert.equal(await get(cached.getService(S.HumiditySensor), C.CurrentRelativeHumidity), 47);
  assert.equal(await get(humidifier, C.CurrentRelativeHumidity), 47);
  assert.equal(await get(humidifier, C.CurrentHumidifierDehumidifierState), 2);
  assert.equal(await get(humidifier, C.RelativeHumidityHumidifierThreshold), 50);
  await humidifier.getCharacteristic(C.Active).handleSetRequest(0);
  await humidifier.getCharacteristic(C.Active).handleSetRequest(1);
  const adjustment = humidifier.getCharacteristic(C.RelativeHumidityHumidifierThreshold).handleSetRequest(60);
  await settle();
  t.mock.timers.tick(100);
  await adjustment;
  assert.deepEqual(writes.splice(0), [{func:'P'}, {pwr:'1',func:'PH'}, {rhset:60}]);
  await purifier.getCharacteristic(C.TargetAirPurifierState).handleSetRequest(0);
  await purifier.getCharacteristic(C.LockPhysicalControls).handleSetRequest(0);
  assert.equal(await get(humidifier, C.LockPhysicalControls), 0);
  await humidifier.getCharacteristic(C.LockPhysicalControls).handleSetRequest(1);
  assert.equal(await get(purifier, C.LockPhysicalControls), 1);
  assert.deepEqual(writes, [{mode: 'M'}, {cl: false}, {cl: true}]);
  assert.equal(await get(quality,C.StatusActive),true);
  assert.equal(await get(quality,C.StatusFault),0);
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(reads, 3);
  assert.equal(await get(humidifier, C.WaterLevel), 0);
  assert.equal(await get(humidifier, C.CurrentHumidifierDehumidifierState), 1);
  await assert.rejects(get(quality, C.PM2_5Density));
  await assert.rejects(get(purifier, C.RotationSpeed));
  await assert.rejects(get(purifier, C.TargetAirPurifierState));
  assert.equal(await get(quality,C.AirQuality), beta === 1 ? 5 : 0);
  assert.equal(await get(quality,C.StatusFault),beta === 1 ? 0 : 1);
  assert.equal(await get(quality,C.StatusActive),beta === 1);
  assert.equal(await get(cached.getService(S.HumiditySensor),C.StatusFault),1);
  await assert.rejects(get(humidifier,C.CurrentRelativeHumidity));
  stop();
  t.mock.timers.tick(120000);
  await settle();
  assert.equal(reads, 3);
});

test('stable ID keeps the original UUID through an address change and filter opt-out', async t => {
  const ip = '192.168.1.23';
  const original = hap.uuid.generate('homebridge-philips-air-purifier:' + ip);
  const a = new PlatformAccessory('Bedroom', original);
  a.context.ip = ip;
  a.addService(S.AirPurifier, 'Bedroom');
  const hosts = [];
  const client = host => {
    hosts.push(host);
    return {
      async status() { return {pwr:'1',iaql:1,pm25:200}; },
      async firmware() { return {modelid:'AC3829/10',serialNumber:'AC-123',swversion:'1.2.3',hwversion:'2.0'}; },
      async filters() { return {flttotal1:800, fltsts0: 0, fltsts1: 400, fltsts2: 90, wicksts: 120}; }
    };
  };
  for (const filters of [true,false]) {
    const {updates, stop} = await launch(t, {client, cached: a,
      devices: [{ip: filters ? ip : '192.168.1.36', name:'Bedroom', id:'bedroom', filters}]});
    assert.ok(updates.length && updates.every(updated => updated.UUID === original));
    const services = a.services.filter(s=>s.UUID===S.FilterMaintenance.UUID);
    assert.equal(services.length, filters ? 5 : 0);
    const info = a.getService(S.AccessoryInformation);
    assert.equal(a.getService(S.AirQualitySensor).getCharacteristic(C.AirQuality).value,5);
    assert.equal(a.getService(S.AirQualitySensor).getCharacteristic(C.PM2_5Density).value,200);
    assert.equal(info.getCharacteristic(C.SerialNumber).value,'AC-123');
    assert.equal(info.getCharacteristic(C.FirmwareRevision).value,'1.2.3');
    assert.equal(info.getCharacteristic(C.HardwareRevision).value,'2.0');
    if (filters) {
      // The empty pre-filter wins over the HEPA filter at 50%.
      assert.deepEqual(services.map(s=>s.getCharacteristic(C.FilterChangeIndication).value),[1,0,0,0,1]);
      assert.equal(services[1].getCharacteristic(C.FilterLifeLevel).value,50);
      assert.equal(services[4].getCharacteristic(C.FilterLifeLevel).value,0);
      assert.equal(services[0].testCharacteristic(C.FilterLifeLevel),false);
    }
    stop();
  }
  assert.deepEqual(hosts,[ip,'192.168.1.36']);
});

test('HTTP writes recover when a restarted purifier has forgotten the key', async t => {
  const purifier = httpPurifier(t);
  const client = clients.http(host);
  await client.status(signal());
  purifier.forget();
  await client.write({pwr:'0'}, signal());
  assert.deepEqual(purifier.commands, ['AA{"pwr":"0"}']);
  assert.equal(purifier.exchanges, 2);
});

test('missing or invalid settings never leave controls that pretend to work', async t => {
  for (const devices of [null, [{name:'Air',ip:'192.168.1.9'},{name:'Air',ip:'192.168.1.9'}]]) {
    const a = new PlatformAccessory('Air', hap.uuid.generate('x'));
    a.addService(S.AirPurifier, 'Air');
    const {removed, errors} = await launch(t, {devices, cached: a});
    if (!devices) {
      assert.deepEqual(removed, [a]);
      continue;
    }
    assert.deepEqual(removed, []);
    assert.equal(errors.length, 1);
    const active = a.getService(S.AirPurifier).getCharacteristic(C.Active);
    await assert.rejects(active.handleSetRequest(1));
    await assert.rejects(active.handleGetRequest());
  }
});

test('a purifier that cannot start is logged and does not stop the others', async t => {
  const {accessories, errors} = await launch(t, {
    devices: [{name:'Broken',ip:'192.168.1.7'}, {name:'Working',ip:'192.168.1.8'}],
    client: ip => {
      if (ip.endsWith('.7')) throw Error('unexpected');
      return {status: async () => ({pwr:'1'})};
    }
  });
  assert.deepEqual(errors, ['Broken: could not start: Error: unexpected']);
  assert.equal(accessories.length, 1);
  assert.equal(await accessories[0].getService(S.AirPurifier).getCharacteristic(C.Active).handleGetRequest(), 1);
});

test('without settings the plugin does nothing', async t => {
  const result = await launch(t, {devices: null, client: assert.fail});
  for (const list of ['accessories', 'removed', 'updates', 'warnings', 'errors']) assert.deepEqual(result[list], [], list);
});
