const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter, once} = require('node:events');
const {createSocket} = require('node:dgram');
const {setTimeout: delay, setImmediate: settle} = require('node:timers/promises');
const {parse, generate} = require('coap-packet');
const {EncryptionContext} = require('air-coap');
const hap = require('@homebridge/hap-nodejs');
const {PlatformAccessory} = require('../node_modules/homebridge/dist/platformAccessory.js');
const clients = require('../dist/client');
const {Session} = require('../dist/session');
const {resend} = require('../dist/resend');
const {Service: S, Characteristic: C} = hap;
const host = '127.0.0.1';
const full = {pwr:'1',om:'2',mode:'M',cl:false,rh:45,rhset:50,func:'PH',wl:100,iaql:2,pm25:9};

// drop(path, count) decides which requests are lost, wait(path) delays a reply.
async function device(t, encrypted, {drop = () => false, wait = () => 0}) {
  const socket = createSocket('udp4');
  socket.bind(0, host);
  await once(socket, 'listening');
  t.after(() => socket.close());
  const codec = new EncryptionContext();
  codec.setClientKey('00000001');
  const seen = {sync: [], status: [], control: []};
  socket.on('message', async (message, peer) => {
    const {token, messageId, options, payload} = parse(message);
    const path = options.filter(o => o.name === 'Uri-Path').at(-1)?.value.toString();
    if (!path) return;
    seen[path].push({messageId, payload: payload.toString()});
    if (drop(path, seen[path].length)) return;
    let body = path === 'sync' ? '00000001' : '{"status":"success"}';
    if (path === 'status') {
      body = JSON.stringify({state:{reported:full}});
      if (encrypted) body = codec.encrypt(body);
    }
    await delay(wait(path));
    socket.send(generate({token, messageId, ack: true, code: '2.05', payload: Buffer.from(body)}), peer.port, host);
  });
  return {seen, port: socket.address().port};
}

for (const protocol of ['plain', 'encrypted']) {
  test(protocol + ' CoAP recovers when the first copy of each request is lost', async t => {
    const {seen, port} = await device(t, protocol === 'encrypted', {drop: (_, count) => count === 1});
    const client = clients[protocol](host, 5000, port);
    assert.equal((await client.status()).pwr, '1');
    seen.control.length = 0;
    await client.write({pwr:'0'});
    assert.equal(seen.control.length, 2);
    if (protocol === 'plain') assert.equal(seen.control[0].messageId, seen.control[1].messageId);
  });

  test(protocol + ' CoAP accepts a slow answer to the first copy', async t => {
    const {port} = await device(t, protocol === 'encrypted', {
      wait: () => 1600, drop: (_, count) => count > 1});
    assert.equal((await clients[protocol](host, 5000, port).status()).pwr, '1');
  });
}

test('resending stops at the deadline and discards unused results', async () => {
  let runs = 0;
  await assert.rejects(resend(AbortSignal.timeout(1300), () => { runs++; return new Promise(() => {}); }), {name:'TimeoutError'});
  await delay(1200);
  assert.equal(runs, 2);
  const discarded = [];
  let count = 0;
  const value = await resend(AbortSignal.timeout(4000), async () => {
    const id = ++count;
    await delay(id === 1 ? 1200 : 400);
    return id;
  }, unused => discarded.push(unused));
  await delay(400);
  assert.equal(value, 1);
  assert.deepEqual(discarded, [2]);
});

test('offline is reported once, on the third failed read in a row', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let offline = 0;
  const session = new Session({async status() { throw Error('lost'); }}, {timeout:1000, interval:60000,
    observe:false, filters:false, debug() {}, report() {}, reportFilters() {}, offline: () => offline++});
  t.after(() => session.stop());
  session.start();
  const counts = [];
  for (let i = 0; i < 5; i++) {
    await settle();
    counts.push(offline);
    t.mock.timers.tick(60000);
  }
  assert.deepEqual(counts, [0,0,1,1,1]);
});

test('commands may use a timeout longer than 7.5 seconds', async t => {
  const session = new Session({write: (_, signal) => delay(8000, undefined, {signal})},
    {timeout:12000, interval:60000, observe:false, filters:false});
  t.after(() => session.stop());
  await session.write({cl:true});
});

async function accessory(t, state, config = {}, write = async () => {}) {
  const original = clients.protocols.get('http');
  const writes = [];
  clients.protocols.set('http', () => ({status: async () => state,
    write: async values => { writes.push(values); return write(values); }}));
  let made, Platform;
  const api = Object.assign(new EventEmitter(), {hap, platformAccessory: PlatformAccessory,
    registerPlatform: (_, name, ctor) => { Platform = ctor; },
    registerPlatformAccessories: (_, name, [a]) => { made = a; }, updatePlatformAccessories() {}});
  require('../dist')(api);
  new Platform({warn() {}, error() {}}, {devices:[{name:'Air',ip:'192.168.1.9',...config}]}, api);
  api.emit('didFinishLaunching');
  t.after(() => { api.emit('shutdown'); clients.protocols.set('http', original); });
  await settle();
  const air = made.getService(S.AirPurifier);
  const humidifier = made.getService(S.HumidifierDehumidifier);
  return {writes, get: c => air.getCharacteristic(c).handleGetRequest(),
    set: (c, v) => air.getCharacteristic(c).handleSetRequest(v),
    humidity: v => humidifier.getCharacteristic(C.RelativeHumidityHumidifierThreshold).handleSetRequest(v)};
}

test('fan speed stays readable in sleep and automatic modes', async t => {
  assert.equal(await (await accessory(t, {...full,om:'s',mode:'S'})).get(C.RotationSpeed), 25);
  assert.equal(await (await accessory(t, {...full,om:'s',mode:'S'}, {sleep_speed:true})).get(C.RotationSpeed), 20);
  assert.equal(await (await accessory(t, {...full,om:'a',mode:'P'})).get(C.RotationSpeed), 25);
});

test('scenes keep Auto and On whatever order the controls arrive in', async t => {
  const a = await accessory(t, full);
  const run = async controls => {
    a.writes.length = 0;
    await Promise.all(controls.map(([c, v]) => a.set(c, v)));
    await delay(550);
    return a.writes.slice();
  };
  const on = [C.Active,1], auto = [C.TargetAirPurifierState,1];
  assert.deepEqual(await run([on,auto,[C.RotationSpeed,50]]), [{pwr:'1'},{mode:'P'}]);
  assert.deepEqual((await run([[C.RotationSpeed,50],auto,on])).slice(1), [{mode:'P'},{pwr:'1'}]);
  assert.deepEqual(await run([[C.RotationSpeed,0],on,auto]), [{pwr:'1'},{mode:'P'}]);
  assert.deepEqual(await run([[C.RotationSpeed,0]]), [{pwr:'0'}]);
});

test('version 3 humidity values select their original targets', async t => {
  const a = await accessory(t, full);
  for (const value of [0,25,50,75,100,40,60,70]) await a.humidity(value);
  assert.deepEqual(a.writes, [{func:'P'},...[40,50,60,70,40,60,70].map(rhset => ({rhset}))]);
});

test('a refused or failed command leaves readings available', async t => {
  const a = await accessory(t, full, {}, async () => { await delay(5); throw Error('rejected'); });
  const results = await Promise.allSettled(Array.from({length:13}, () => a.set(C.LockPhysicalControls, 1)));
  assert.ok(results.every(r => r.status === 'rejected'));
  assert.equal(await a.get(C.Active), 1);
});

async function optionalServices(t, states, cached) {
  t.mock.timers.enable({apis:['setTimeout']});
  const original = clients.protocols.get('http');
  let reads = 0, made = cached, Platform, updates = 0;
  clients.protocols.set('http', () => ({status: async () => states[Math.min(reads++, states.length - 1)]}));
  const api = Object.assign(new EventEmitter(), {hap, platformAccessory: PlatformAccessory,
    registerPlatform: (_, name, ctor) => { Platform = ctor; },
    registerPlatformAccessories: (_, name, [a]) => { made = a; },
    updatePlatformAccessories: () => { updates++; }});
  require('../dist')(api);
  const platform = new Platform({warn() {}, error() {}}, {devices:[{name:'Air',ip:'192.168.1.9'}]}, api);
  if (cached) platform.configureAccessory(cached);
  api.emit('didFinishLaunching');
  t.after(() => { api.emit('shutdown'); clients.protocols.set('http', original); });
  await settle();
  return {accessory: made, updates: () => updates,
    has: () => [S.HumiditySensor, S.HumidifierDehumidifier].map(type => !!made.getService(type)),
    next: async () => { t.mock.timers.tick(60000); await settle(); }};
}
const plainPurifier = {pwr:'1',om:'2',mode:'M',cl:false,iaql:2,pm25:9};
const oldAccessory = () => {
  const a = new PlatformAccessory('Air', hap.uuid.generate('homebridge-philips-air-new:192.168.1.9'));
  a.addService(S.AirPurifier, 'Air');
  a.addService(S.HumiditySensor, 'Humidity', 'Humidity');
  a.addService(S.HumidifierDehumidifier, 'Humidifier', 'Humidifier');
  return a;
};

test('a purifier without a humidifier has no humidity controls and no failing readings', async t => {
  const a = await optionalServices(t, [plainPurifier]);
  assert.deepEqual(a.has(), [false,false]);
  assert.equal(a.updates(), 0);
  for (const service of a.accessory.services) for (const c of service.characteristics)
    if (c.UUID !== C.Identify.UUID) await c.handleGetRequest();
});

test('a purifier that measures humidity without humidifying gets only the sensor', async t => {
  assert.deepEqual((await optionalServices(t, [{...plainPurifier,rh:45,func:'P'}])).has(), [true,false]);
});

test('humidity controls appear once and survive incomplete readings and a restart', async t => {
  const a = await optionalServices(t, [plainPurifier,full,plainPurifier]);
  assert.deepEqual(a.has(), [false,false]);
  await a.next();
  assert.deepEqual(a.has(), [true,true]);
  assert.equal(a.updates(), 1);
  for (let i = 0; i < 5; i++) await a.next();
  assert.deepEqual(a.has(), [true,true]);
  Object.assign(a.accessory, {_associatedPlugin:'homebridge-philips-air-new', _associatedPlatform:'philipsAirNew'});
  const restored = PlatformAccessory.deserialize(JSON.parse(JSON.stringify(PlatformAccessory.serialize(a.accessory))));
  t.mock.timers.reset();
  const b = await optionalServices(t, [plainPurifier], restored);
  for (let i = 0; i < 5; i++) await b.next();
  assert.deepEqual(b.has(), [true,true]);
});

test('leftover humidity controls go after three readings with the power on', async t => {
  const off = {...plainPurifier,pwr:'0'};
  const a = await optionalServices(t, [off,off,off,plainPurifier], oldAccessory());
  for (let i = 0; i < 4; i++) await a.next();
  assert.deepEqual(a.has(), [true,true]);
  await a.next();
  assert.deepEqual(a.has(), [false,false]);
});
