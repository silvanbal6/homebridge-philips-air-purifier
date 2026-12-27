const test = require('node:test');
const {describe} = test;
const assert = require('node:assert/strict');
const {setTimeout: delay, setImmediate: settle} = require('node:timers/promises');
const {generate} = require('coap-packet');
const {encrypt} = require('../dist/encryptedCoap');
const clients = require('../dist/client');
const {Session} = require('../dist/session');
const {resend} = require('../dist/resend');
const {hap, launch, restart} = require('./helpers/homebridge.cjs');
const {coapPurifier, host} = require('./helpers/purifier.cjs');
const {Service: S, Characteristic: C} = hap;
const full = {pwr:'1',om:'2',mode:'M',cl:false,rh:45,rhset:50,func:'PH',wl:100,iaql:2,pm25:9};

// drop(path, count) decides which requests are lost, wait(path) delays a reply.
async function device(t, encrypted, {drop = () => false, wait = () => 0}) {
  const count = {sync: 0, status: 0, control: 0};
  const {seen, port} = await coapPurifier(t, async (path, request, send) => {
    if (drop(path, ++count[path])) return;
    let body = path === 'sync' ? '00000001' : '{"status":"success"}';
    if (path === 'status') {
      body = JSON.stringify({state:{reported:full}});
      if (encrypted) body = encrypt('00000002', body);
    }
    await delay(wait(path));
    send(body);
  });
  return {port, seen: path => seen.filter(s => s.path === path)};
}
const soon = () => AbortSignal.timeout(5000);

// These wait for real resends, so they run side by side.
describe('lost and slow packets', {concurrency: true}, () => {
  for (const protocol of ['plain', 'encrypted']) {
    test(protocol + ' CoAP recovers when the first copy of each request is lost', async t => {
      const {seen, port} = await device(t, protocol === 'encrypted', {drop: (_, count) => count === 1});
      const client = clients[protocol](host, port);
      assert.equal((await client.status(soon())).pwr, '1');
      await client.write({pwr:'0'}, soon());
      const copies = seen('control');
      assert.equal(copies.length, 2);
      if (protocol === 'plain') assert.equal(copies[0].messageId, copies[1].messageId);
    });

    test(protocol + ' CoAP accepts a slow answer to the first copy', async t => {
      const {port} = await device(t, protocol === 'encrypted', {
        wait: () => 1600, drop: (_, count) => count > 1});
      assert.equal((await clients[protocol](host, port).status(soon())).pwr, '1');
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

  test('live updates start when the first observation request is lost', async t => {
    // status copy 1 is lost, so only a repeated observation can answer.
    const {seen, port} = await device(t, true, {drop: (path, count) => path === 'status' && count === 1});
    const stream = clients.encrypted(host, port).observe(soon());
    assert.equal((await stream.next()).value.pwr, '1');
    assert.equal(seen('status').length, 2);
    await stream.return();
  });

  test('plain CoAP stops resending after an empty acknowledgement', async t => {
    const {seen, port} = await coapPurifier(t, async (path, {messageId}, send, raw) => {
      raw(generate({code: '0.00', ack: true, messageId}));
      await delay(1500);
      send('{"state":{"reported":{"pwr":"1"}}}', [], {ack: false, confirmable: true, messageId: 9});
    });
    assert.equal((await clients.plain(host, port).status(soon())).pwr, '1');
    await delay(20);
    assert.deepEqual(seen.map(s => [s.code, s.messageId === 9]), [['0.01', false], ['0.00', true]]);
  });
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

test('commands may use the full configured timeout', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const session = new Session({async write() {}}, {timeout:12000, interval:60000, observe:false, filters:false});
  t.after(() => session.stop());
  await session.write({cl:true});
  assert.deepEqual(timeout.mock.calls.map(c => c.arguments), [[12000]]);
});

async function accessory(t, state, config = {}, write = async () => {}) {
  const writes = [];
  const {accessories: [made]} = await launch(t, {devices: [{name:'Air',ip:'192.168.1.9',...config}],
    client: () => ({status: async () => state, write: async values => { writes.push(values); return write(values); }})});
  const air = made.getService(S.AirPurifier);
  const humidifier = made.getService(S.HumidifierDehumidifier);
  return {writes, humidityRange: humidifier.getCharacteristic(C.RelativeHumidityHumidifierThreshold).props,
    get: c => air.getCharacteristic(c).handleGetRequest(),
    set: (c, v) => air.getCharacteristic(c).handleSetRequest(v),
    humidity: v => humidifier.getCharacteristic(C.RelativeHumidityHumidifierThreshold).handleSetRequest(v)};
}

test('fan speed stays readable in sleep and automatic modes', async t => {
  assert.equal(await (await accessory(t, {...full,om:'s',mode:'S'})).get(C.RotationSpeed), 25);
  assert.equal(await (await accessory(t, {...full,om:'s',mode:'S'}, {sleep_speed:true})).get(C.RotationSpeed), 20);
  assert.equal(await (await accessory(t, {...full,om:'a',mode:'P'})).get(C.RotationSpeed), 25);
});

test('scenes send one consistent set of commands whatever order the controls arrive in', async t => {
  const a = await accessory(t, full);
  const run = async controls => {
    const results = [];
    for (const order of [controls, controls.toReversed()]) {
      a.writes.length = 0;
      await Promise.all(order.map(([c, v]) => a.set(c, v)));
      results.push(a.writes.slice());
    }
    assert.deepEqual(results[0], results[1]);
    return results[0];
  };
  const on = [C.Active,1], off = [C.Active,0], auto = [C.TargetAirPurifierState,1];
  const manual = [C.TargetAirPurifierState,0], speed = v => [C.RotationSpeed,v];
  assert.deepEqual(await run([on,auto,speed(50)]), [{pwr:'1'},{mode:'P'}]);
  assert.deepEqual(await run([speed(0),on,auto]), [{pwr:'1'},{mode:'P'}]);
  assert.deepEqual(await run([on,manual,speed(50)]), [{pwr:'1'},{mode:'M',om:'2'}]);
  assert.deepEqual(await run([off,speed(50),auto]), [{pwr:'0'}]);
  assert.deepEqual(await run([off,speed(0)]), [{pwr:'0'}]);
  assert.deepEqual(await run([speed(0)]), [{pwr:'0'}]);
  assert.deepEqual(await run([manual]), [{mode:'M'}]);
});

test('humidity targets use the nearest supported value', async t => {
  const a = await accessory(t, full);
  // Apple Home draws the bar outside its track when the range does not start at 0.
  const {minValue, maxValue} = a.humidityRange;
  assert.deepEqual([minValue, maxValue], [0, 100]);
  for (const value of [0,20,40,50,60,70,80,100]) await a.humidity(value);
  assert.deepEqual(a.writes.map(w => w.rhset), [40,40,40,50,60,70,70,70]);
});

test('a refused or failed command leaves readings available', async t => {
  const a = await accessory(t, full, {}, async () => { await delay(5); throw Error('rejected'); });
  const results = await Promise.allSettled(Array.from({length:13}, () => a.set(C.LockPhysicalControls, 1)));
  assert.ok(results.every(r => r.status === 'rejected'));
  assert.equal(await a.get(C.Active), 1);
});

async function optionalServices(t, states, cached, config = {}) {
  t.mock.timers.enable({apis:['setTimeout']});
  let reads = 0;
  const {accessories: [accessory], updates, warnings} = await launch(t, {cached, devices: [{name:'Air',ip:'192.168.1.9',...config}],
    client: () => ({status: async () => states[Math.min(reads++, states.length - 1)]})});
  return {accessory, warnings, updates: () => updates.length,
    has: () => [S.HumiditySensor, S.HumidifierDehumidifier].map(type => !!accessory.getService(type)),
    next: async () => { t.mock.timers.tick(60000); await settle(); }};
}
const plainPurifier = {pwr:'1',om:'2',mode:'M',cl:false,iaql:2,pm25:9};

test('a purifier without a humidifier has no humidity controls and no failing readings', async t => {
  const a = await optionalServices(t, [plainPurifier]);
  assert.deepEqual(a.has(), [false,false]);
  assert.equal(a.updates(), 1); // Only the child lock was added.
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
  assert.equal(a.updates(), 2);
  for (let i = 0; i < 5; i++) await a.next();
  assert.equal(a.updates(), 2);
  assert.deepEqual(a.has(), [true,true]);
  const restored = restart(a.accessory);
  t.mock.timers.reset();
  const b = await optionalServices(t, [plainPurifier], restored);
  for (let i = 0; i < 5; i++) await b.next();
  assert.deepEqual(b.has(), [true,true]);
});

test('controls of a replaced purifier go when the new model does not report them', async t => {
  const a = await optionalServices(t, [{...full,modelid:'AC3829/10'},{...plainPurifier,modelid:'AC3829/10'},
    {...plainPurifier,modelid:'AC1715'}]);
  await a.next();
  assert.deepEqual(a.has(), [true,true]);
  await a.next();
  assert.deepEqual(a.has(), [false,false]);
});

test('every filter appears, and the one that needs attention first is linked and last', async t => {
  const hours = {fltsts0:180,flttotal0:360,fltsts1:480,flttotal1:4800};
  const carbon = {fltsts2:1200,flttotal2:2400};
  const a = await optionalServices(t, [{...plainPurifier,...hours},{...plainPurifier,...hours,...carbon,fltsts0:0},
    {...plainPurifier,...hours,...carbon,fltsts0:0},{...plainPurifier,...hours,...carbon,fltsts0:360},plainPurifier],
  undefined, {filters:true});
  const air = a.accessory.getService(S.AirPurifier);
  const shown = () => a.accessory.services.filter(s => s.UUID === S.FilterMaintenance.UUID).map(s =>
    [s.subtype, ...[C.FilterChangeIndication, C.FilterLifeLevel].map(c => s.getCharacteristic(c).value)].join(' '));
  const seen = [shown()];
  for (let i = 0; i < 4; i++) {
    await a.next();
    seen.push(shown());
    assert.deepEqual(air.linkedServices.map(s => s.subtype), ['Filter']);
  }
  const due = ['Pre-filter 1 0','HEPA filter 0 10','Active carbon filter 0 50','Filter 1 0'];
  const renewed = ['Pre-filter 0 100','HEPA filter 0 10','Active carbon filter 0 50','Filter 0 10'];
  assert.deepEqual(seen, [['Pre-filter 0 50','HEPA filter 0 10','Filter 0 10'], due, due, renewed, renewed]);
  assert.deepEqual(a.warnings, ['Air: Pre-filter needs attention']);
  const names = accessory => accessory.services.filter(s => s.UUID === S.FilterMaintenance.UUID)
    .map(s => s.getCharacteristic(C.ConfiguredName).value);
  assert.deepEqual(names(a.accessory), ['Pre-filter','HEPA filter','Active carbon filter','Most urgent filter']);
  // A name chosen in an app survives a restart.
  await a.accessory.getServiceById(S.FilterMaintenance, 'HEPA filter').getCharacteristic(C.ConfiguredName).handleSetRequest('Mine');
  const restored = restart(a.accessory);
  t.mock.timers.reset();
  const b = await optionalServices(t, [{...plainPurifier,...hours,...carbon}], restored, {filters:true});
  assert.deepEqual(names(b.accessory), ['Pre-filter','Mine','Active carbon filter','Most urgent filter']);
  assert.deepEqual(b.accessory.getService(S.AirPurifier).linkedServices.map(s => s.subtype), ['Filter']);
  assert.equal(b.accessory.services.filter(s => s.UUID === S.FilterMaintenance.UUID).length, 4);
});

test('plain CoAP reports an unreachable network instead of crashing', async () => {
  await assert.rejects(clients.plain('255.255.255.255').status(AbortSignal.timeout(500)));
});
