const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter, once} = require('node:events');
const {createSocket} = require('node:dgram');
const {parse, generate} = require('coap-packet');
const {EncryptionContext} = require('air-coap');
const clients = require('../dist/client');
const host = '127.0.0.1';

function mockHttp(t, create) {
  const original = clients.protocols.get('http');
  clients.protocols.set('http', create);
  t.after(() => clients.protocols.set('http', original));
}

for (const protocol of ['plain', 'encrypted']) {
  test(protocol + ' CoAP reads status and sends a command', async t => {
    const socket = createSocket('udp4');
    socket.bind(0, host);
    await once(socket, 'listening');
    t.after(() => socket.close());
    const codec = new EncryptionContext();
    codec.setClientKey('00000001');
    let desired;
    socket.on('message', (message, peer) => {
      const {token, messageId, options, payload} = parse(message);
      const path = options.filter(o => o.name === 'Uri-Path').at(-1)?.value.toString();
      if (!path) return;
      let body;
      if (path === 'sync') body = '00000001';
      if (path === 'status') {
        body = JSON.stringify({state: {reported: {pwr: '1'}}});
        if (protocol === 'encrypted') body = codec.encrypt(body);
      }
      if (path === 'control') {
        const data = protocol === 'encrypted' ? codec.decrypt(payload.toString()) : payload.toString();
        desired = JSON.parse(data).state.desired;
        body = '{"status":"success"}';
      }
      socket.send(generate({token, messageId, ack: true, code: '2.05',
        options: path === 'status' ? [{name: 'Observe', value: Buffer.from([1])}] : [],
        payload: Buffer.from(body)}), peer.port, host);
    });
    const client = clients[protocol](host, 1500, socket.address().port);
    assert.deepEqual(await client.status(), {pwr: '1'});
    await client.write({pwr: '0'});
    assert.equal(desired.pwr, '0');
    if (client.observe) {
      const stream = client.observe(AbortSignal.timeout(1500));
      assert.deepEqual((await stream.next()).value, {pwr: '1'});
      await stream.return();
    }
  });
}

test('HomeKit keeps devices independent and recovers after a failed write', async t => {
  const hap = require('@homebridge/hap-nodejs');
  const {PlatformAccessory} = require('../node_modules/homebridge/dist/platformAccessory.js');
  const accessories = [];
  const api = Object.assign(new EventEmitter(), {
    hap, platformAccessory: PlatformAccessory,
    registerPlatform: (_, name, ctor) => { api.Platform = ctor; },
    registerPlatformAccessories: (_, name, list) => accessories.push(...list),
    updatePlatformAccessories() {}
  });
  require('../dist')(api);
  const writes = [];
  mockHttp(t, ip => ({
    status: async () => ({pwr: '1', om: ip.split('.').pop(), mode: 'P', rh: 45, rhset: 50}),
    write: async values => {
      writes.push({ip, values});
      if (writes.length === 1) throw Error('offline');
    }
  }));
  const devices = [1,2].map(n => ({name: 'Air', ip: '192.168.1.' + n, temperature_sensor: true,
    sleep_speed: true, humidifier: true, light_control: true, humidity_sensor: true}));
  new api.Platform({warn() {}}, {devices}, api);
  t.after(() => api.emit('shutdown'));
  api.emit('didFinishLaunching');
  await new Promise(resolve => setImmediate(resolve));
  const {Service: S, Characteristic: C} = hap;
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
  const {createDiffieHellman, createCipheriv, createDecipheriv, randomBytes} = require('node:crypto');
  const dh = createDiffieHellman(clients.P, 'hex', clients.G, 'hex');
  const hellman = dh.generateKeys('hex');
  const key = randomBytes(16);
  const seal = (data, secret) => {
    const cipher = createCipheriv('aes-128-cbc', secret, Buffer.alloc(16));
    return Buffer.concat([cipher.update(data), cipher.final()]);
  };
  let command;
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/security')) {
      const secret = dh.computeSecret(JSON.parse(options.body).diffie, 'hex').subarray(0,16);
      return Response.json({hellman, key: seal(key, secret).toString('hex')});
    }
    assert.ok(url.endsWith('/1/air'));
    if (options.method === 'GET') return new Response(seal('AA{"pwr":"1"}', key).toString('base64'));
    const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16));
    command = Buffer.concat([decipher.update(Buffer.from(options.body, 'base64')), decipher.final()]).toString();
    return new Response('');
  });
  const client = clients.http(host, 1500);
  assert.deepEqual(await client.status(), {pwr: '1'});
  await client.write({pwr:'0'});
  assert.equal(command, 'AA{"pwr":"0"}');
});

for (const beta of [1, 2]) test('cached accessory ' + beta + ' and humidity controls', async t => {
  const hap = require('@homebridge/hap-nodejs');
  const {PlatformAccessory} = require('../node_modules/homebridge/dist/platformAccessory.js');
  const {Service: S, Characteristic: C} = hap;
  const ip = '192.168.1.12';
  const cached = new PlatformAccessory('Philips', hap.uuid.generate('homebridge-philips-air-new:' + ip));
  cached.context.ip = ip;
  const purifier = cached.addService(S.AirPurifier, 'Philips');
  if (beta === 1) for (const type of [S.Lightbulb, S.Switch, S.FilterMaintenance, S.AirQualitySensor,
    S.HumidifierDehumidifier, S.HumiditySensor, S.TemperatureSensor]) {
    cached.addService(type, 'Old', type.UUID);
  }
  let updated;
  const api = Object.assign(new EventEmitter(), {
    hap, platformAccessory: PlatformAccessory,
    registerPlatform: (_, name, ctor) => { api.Platform = ctor; },
    updatePlatformAccessories: list => { updated = list; }
  });
  require('../dist')(api);
  const writes = [];
  let reads = 0;
  mockHttp(t, () => ({
    status: async () => {
      if (++reads === 1) throw Error('offline');
      return {pwr: '1', mode: reads === 2 ? 'P' : undefined, om: reads === 2 ? '2' : undefined, cl: true, rh: reads === 2 ? 47 : 120, rhset: 50, func: 'PH', wl: reads === 2 ? 1 : 0, iaql: reads === 2 ? 7 : (beta === 1 ? 12 : 99), pm25: reads === 2 ? 14 : undefined};
    },
    write: async values => { writes.push(values); }
  }));
  t.mock.timers.enable({apis: ['setTimeout']});
  const devices = [{ip, name: 'Philips', light_control: true, humidifier: true}];
  const platform = new api.Platform({warn() {}}, {devices}, api);
  platform.configureAccessory(cached);
  api.emit('didFinishLaunching');
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  assert.equal(updated[0], cached);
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
  api.emit('shutdown');
  t.mock.timers.tick(120000);
  await settle();
  assert.equal(reads, 3);
});

test('stable ID keeps the original UUID through an address change and filter opt-out', async t => {
  const hap = require('@homebridge/hap-nodejs');
  const {PlatformAccessory} = require('../node_modules/homebridge/dist/platformAccessory.js');
  const {Service: S, Characteristic: C} = hap;
  const ip = '192.168.1.23';
  const original = hap.uuid.generate('homebridge-philips-air-new:' + ip);
  const a = new PlatformAccessory('Bedroom', original);
  a.context.ip = ip;
  a.addService(S.AirPurifier, 'Bedroom');
  const hosts = [];
  mockHttp(t, host => {
    hosts.push(host);
    return {
      async status() { return {pwr:'1',iaql:1,pm25:200}; },
      async firmware() { return {modelid:'AC3829/10',serialNumber:'AC-123',swversion:'1.2.3',hwversion:'2.0'}; },
      async filters() { return {flttotal1:800, fltsts0: 0, fltsts1: 400, fltsts2: 90, wicksts: 120}; }
    };
  });
  for (const filters of [true,false]) {
    const api = Object.assign(new EventEmitter(), {
      hap, platformAccessory: PlatformAccessory,
      registerPlatform: (_, name, ctor) => { api.Platform = ctor; },
      updatePlatformAccessories: ([updated]) => assert.equal(updated.UUID,original)
    });
    require('../dist')(api);
    const devices = [{ip: filters ? ip : '192.168.1.36', name:'Bedroom', id:'bedroom',filters}];
    const platform = new api.Platform({warn(){}},{devices},api);
    platform.configureAccessory(a);
    api.emit('didFinishLaunching');
    await new Promise(resolve=>setImmediate(resolve));
    const services = a.services.filter(s=>s.UUID===S.FilterMaintenance.UUID);
    assert.equal(services.length, filters ? 4 : 0);
    const info = a.getService(S.AccessoryInformation);
    assert.equal(a.getService(S.AirQualitySensor).getCharacteristic(C.AirQuality).value,5);
    assert.equal(a.getService(S.AirQualitySensor).getCharacteristic(C.PM2_5Density).value,200);
    assert.equal(info.getCharacteristic(C.SerialNumber).value,'AC-123');
    assert.equal(info.getCharacteristic(C.FirmwareRevision).value,'1.2.3');
    assert.equal(info.getCharacteristic(C.HardwareRevision).value,'2.0');
    if (filters) {
      assert.equal(services[1].getCharacteristic(C.FilterLifeLevel).value,50);
      assert.equal(services[0].testCharacteristic(C.FilterLifeLevel),false);
    }
    if (filters) assert.deepEqual(services.map(s=>s.getCharacteristic(C.FilterChangeIndication).value),[1,0,0,0]);
    api.emit('shutdown');
  }
  assert.deepEqual(hosts,[ip,'192.168.1.36']);
});

test('HTTP writes recover when a restarted purifier has forgotten the key', async t => {
  const {createDiffieHellman, createCipheriv, createDecipheriv, randomBytes} = require('node:crypto');
  let key, exchanges = 0;
  const commands = [];
  const seal = (data, secret) => {
    const cipher = createCipheriv('aes-128-cbc', secret, Buffer.alloc(16));
    return Buffer.concat([cipher.update(data), cipher.final()]);
  };
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/security')) {
      exchanges++;
      const dh = createDiffieHellman(clients.P, 'hex', clients.G, 'hex');
      const hellman = dh.generateKeys('hex');
      key = randomBytes(16);
      const secret = dh.computeSecret(JSON.parse(options.body).diffie, 'hex').subarray(0,16);
      return Response.json({hellman, key: seal(key, secret).toString('hex')});
    }
    if (!key) return new Response('', {status:400});
    if (options.method === 'GET') return new Response(seal('AA{"pwr":"1"}', key).toString('base64'));
    const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16));
    commands.push(Buffer.concat([decipher.update(Buffer.from(options.body, 'base64')), decipher.final()]).toString());
    return new Response('');
  });
  const client = clients.http(host, 1500);
  await client.status();
  key = undefined;
  await client.write({pwr:'0'});
  assert.deepEqual(commands, ['AA{"pwr":"0"}']);
  assert.equal(exchanges, 2);
});

test('missing or invalid settings never leave controls that pretend to work', async t => {
  const hap = require('@homebridge/hap-nodejs');
  const {PlatformAccessory} = require('../node_modules/homebridge/dist/platformAccessory.js');
  const {Service: S, Characteristic: C} = hap;
  for (const devices of [undefined, [{name:'Air',ip:'192.168.1.9'},{name:'Air',ip:'192.168.1.9'}]]) {
    const removed = [], errors = [];
    const api = Object.assign(new EventEmitter(), {hap, platformAccessory: PlatformAccessory,
      registerPlatform: (_, name, ctor) => { api.Platform = ctor; },
      unregisterPlatformAccessories: (_, name, list) => removed.push(...list)});
    require('../dist')(api);
    const platform = new api.Platform({warn() {}, error: m => errors.push(m)}, {devices}, api);
    const a = new PlatformAccessory('Air', hap.uuid.generate('x'));
    a.addService(S.AirPurifier, 'Air');
    platform.configureAccessory(a);
    api.emit('didFinishLaunching');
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
