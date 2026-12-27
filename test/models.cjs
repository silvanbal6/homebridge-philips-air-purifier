const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {setImmediate: settle} = require('node:timers/promises');
const hap = require('@homebridge/hap-nodejs');
const {PlatformAccessory} = require('../node_modules/homebridge/dist/platformAccessory.js');
const {protocols} = require('../dist/client');
const {adapt, translate} = require('../dist/models');
const {validateStatus} = require('../dist/readings');
const {modelReport} = require('../dist/report');
const {Service: S, Characteristic: C} = hap;

const numbered = (model, mode, more) => ({D01S05:model,D01S12:'1.0.7',D03102:1,D03120:2,D03221:9,D0310C:mode,...more});
const worded = (model, mode) => ({'D01-05':model,'D03-02':'ON','D03-12':mode,'D03-32':2,'D03-33':9});

async function home(t, state, cached) {
  const original = protocols.get('coap');
  const writes = [], warnings = [];
  protocols.set('coap', () => ({status: async () => state, write: async values => { writes.push(values); }}));
  let made = cached, Platform;
  const api = Object.assign(new EventEmitter(), {hap, platformAccessory: PlatformAccessory,
    registerPlatform: (_, name, ctor) => { Platform = ctor; },
    registerPlatformAccessories: (_, name, [a]) => { made = a; }, updatePlatformAccessories() {}});
  require('../dist')(api);
  const platform = new Platform({warn: m => warnings.push(m), error() {}},
    {devices:[{name:'Air',ip:'192.168.1.9',protocol:'coap'}]}, api);
  if (cached) platform.configureAccessory(cached);
  api.emit('didFinishLaunching');
  t.after(() => { api.emit('shutdown'); protocols.set('coap', original); });
  await settle();
  const air = made.getService(S.AirPurifier);
  return {accessory: made, air, writes, warnings, get: c => air.getCharacteristic(c).handleGetRequest(),
    set: async (c, v) => { writes.length = 0; await air.getCharacteristic(c).handleSetRequest(v); return writes.slice(); }};
}

test('newer purifiers report the original names', () => {
  const s = validateStatus(translate(numbered('AC3420/10', 19, {D03103:1,D03125:44,D0540E:400,D05408:800,D0520D:5})));
  assert.deepEqual(s, {pwr:1,cl:1,om:'2',mode:'M',modelid:'AC3420/10',swversion:'1.0.7',rh:44,pm25:9,iaql:2,
    fltsts1:400,flttotal1:800,steps:3});
  const w = validateStatus(translate(worded('AC1715/10', 'Auto General')));
  assert.deepEqual([w.pwr,w.mode,w.om,w.steps,w.pm25], [1,'P','other',4,9]);
  assert.equal(validateStatus(translate({...worded('AC1715/10','Turbo'),'D03-02':'OFF'})).pwr, 0);
  assert.throws(() => validateStatus(translate({...worded('AC1715/10','Turbo'),'D03-02':'MAYBE'})));
});

test('original purifiers pass through unchanged', async () => {
  const raw = {pwr:'1',om:'2',mode:'M',modelid:'AC2729/10',rh:45};
  assert.equal(translate(raw), raw);
  const writes = [];
  const client = adapt({status: async () => raw, write: async v => { writes.push(v); }});
  const sent = [{pwr:'0'},{mode:'S',om:'s'},{pwr:'1',func:'PH'},{rhset:50},{cl:true}];
  for (const values of sent) await client.write(values);
  assert.deepEqual(writes, sent);
});

test('every fan speed of each newer model is sent and read back', async t => {
  const turbo = {D0310A:2,D0310C:18};
  const cases = [
    [numbered('AC0850/11', 0), [{D0310A:2,D0310C:17},turbo], {D0310A:2,D0310C:0}],
    [numbered('AC0950/10', 0), [17,19,18].map(D0310C => ({D0310C})), {D0310C:0}],
    [numbered('AC2210/10', 0), [17,1,2,3,4,5,18].map(D0310C => ({D0310C})), {D0310C:0}],
    [numbered('AC3220/10', 0), [17,1,2,3,4,5,18].map(D0310C => ({D0310C})), {D0310C:0}],
    [numbered('AC4220/12', 0), [17,1,2,3,4,5].map(D0310C => ({D0310C})), {D0310C:0}],
    [worded('AC1715/10', 'Auto General'), ['Sleep','Gentle/Speed 1','Speed 2','Turbo'].map(m => ({'D03-12':m})), {'D03-12':'Auto General'}],
    [worded('AC0850/11', 'Auto General'), ['Sleep','Turbo'].map(m => ({'D03-12':m})), {'D03-12':'Auto General'}]
  ];
  for (const [state, steps, auto] of cases) await t.test(state.D01S05 ?? state['D01-05'], async t => {
    const h = await home(t, state);
    assert.equal(await h.get(C.TargetAirPurifierState), 1);
    assert.deepEqual(h.warnings, []);
    for (const [i, step] of steps.entries()) {
      // Apple Home can send whole percentages.
      assert.deepEqual(await h.set(C.RotationSpeed, Math.round(100 * (i + 1) / steps.length)), [step]);
      assert.equal(translate({...state,...step}).om, String(i + 1));
    }
    assert.deepEqual(await h.set(C.TargetAirPurifierState, 1), [auto]);
    assert.deepEqual(await h.set(C.Active, 0), ['D03-02' in state ? {'D03-02':'OFF'} : {D03102:0}]);
    assert.deepEqual(await h.set(C.Active, 1), ['D03-02' in state ? {'D03-02':'ON'} : {D03102:1}]);
  });
});

test('controls appear only when a newer model reports them', async t => {
  const plain = await home(t, numbered('AC0850/11', 17));
  assert.equal(plain.air.testCharacteristic(C.LockPhysicalControls), false);
  assert.equal(plain.accessory.getService(S.HumidifierDehumidifier), undefined);
  for (const c of plain.air.characteristics) if (c.UUID !== C.Identify.UUID) await c.handleGetRequest();
  const full = await home(t, numbered('AC3420/10', 17, {D03103:0,D03125:44}));
  assert.deepEqual(await full.set(C.LockPhysicalControls, 1), [{D03103:1}]);
  assert.ok(full.accessory.getService(S.HumiditySensor));
  assert.equal(full.accessory.getService(S.HumidifierDehumidifier), undefined);
});

test('manual returns to the last fan speed', async () => {
  const writes = [];
  let mode = 2;
  const client = adapt({status: async () => numbered('AC2210/10', mode), write: async v => { writes.push(v); }});
  await client.status();
  mode = 0;
  await client.status();
  await client.write({mode:'M'});
  assert.deepEqual(writes, [{D0310C:2}]);
});

test('an unknown newer model shows readings and never receives a command', async t => {
  const h = await home(t, numbered('AC9999/10', 3));
  assert.equal(h.warnings.length, 1);
  assert.match(h.warnings[0], /AC9999\/10 is not supported yet/);
  for (const c of h.air.characteristics) if (c.UUID !== C.Identify.UUID) await c.handleGetRequest();
  assert.equal(await h.accessory.getService(S.AirQualitySensor).getCharacteristic(C.PM2_5Density).handleGetRequest(), 9);
  for (const [c, v] of [[C.Active,0],[C.TargetAirPurifierState,1],[C.RotationSpeed,50]]) await assert.rejects(h.set(c, v));
  assert.deepEqual(h.writes, []);
});

test('a command before the first reading waits until the model is known', async () => {
  const writes = [];
  const client = adapt({status: async () => numbered('AC2210/10', 1), write: async v => { writes.push(v); }});
  await client.write({pwr:'0'});
  assert.deepEqual(writes, [{D03102:0}]);
});

test('fan speeds of a newer model survive a restart', async t => {
  const first = await home(t, numbered('AC2210/10', 3));
  assert.ok(Math.abs(await first.get(C.RotationSpeed) - 400 / 7) < 0.01);
  Object.assign(first.accessory, {_associatedPlugin:'homebridge-philips-air-new', _associatedPlatform:'philipsAirNew'});
  const restored = PlatformAccessory.deserialize(JSON.parse(JSON.stringify(PlatformAccessory.serialize(first.accessory))));
  const again = await home(t, numbered('AC2210/10', 3), restored);
  assert.equal(again.accessory, restored);
  assert.ok(Math.abs(again.air.getCharacteristic(C.RotationSpeed).props.minStep - 100 / 7) < 0.01);
});

test('model reports hide everything that can identify a purifier or its owner', () => {
  const report = modelReport({D01S05:'AC9999/10',D01S03:'Anna bedroom',D01S0D:'SN12345',D01102:4321,DeviceId:'abc123',
    ProductId:77,mac:'aa:bb',serial:55,wifi_ssid:'Home',Runtime:123456789,StatusType:'status',D03102:1,D0310C:19,'D03-12':'Speed 2',
    D03999:'call me <b>',nested:{key:'private'},list:[1],ConnectType:'Online','bad key\n':1}, 'coap', '1.2.3');
  for (const secret of ['Anna','SN12345','4321','abc123','77','aa:bb','55','Home','123456789','private','<b>','bad key']) {
    assert.ok(!report.includes(secret), secret);
  }
  for (const line of ['D01S05: "AC9999/10"','D03102: 1','D0310C: 19','D03-12: "Speed 2"','D01S03: hidden','nested: object, hidden']) {
    assert.ok(report.split('\n').includes(line), line);
  }
});
