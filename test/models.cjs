const test = require('node:test');
const assert = require('node:assert/strict');
const {adapt, translate} = require('../dist/models');
const {validateStatus} = require('../dist/readings');
const {modelReport} = require('../dist/report');
const {hap, launch, restart} = require('./helpers/homebridge.cjs');
const {Service: S, Characteristic: C} = hap;

const numbered = (model, mode, more) => ({D01S05:model,D01S12:'1.0.7',D03102:1,D03120:2,D03221:9,D0310C:mode,...more});
const worded = (model, mode) => ({'D01-05':model,'D03-02':'ON','D03-12':mode,'D03-32':2,'D03-33':9});

async function home(t, state, cached) {
  const writes = [];
  const {accessories: [accessory], warnings} = await launch(t, {cached,
    client: () => ({status: async () => state, write: async values => { writes.push(values); }})});
  const air = accessory.getService(S.AirPurifier);
  return {accessory, air, writes, warnings, get: c => air.getCharacteristic(c).handleGetRequest(),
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

const older = (model, mode, om) => ({modelid:model+'/10',pwr:'1',mode,om,pm25:9,iaql:2});

test('every fan speed of each older model is sent and read back', async t => {
  const M = (...speeds) => speeds.map(om => ({mode:'M',om}));
  const two = [{mode:'S',om:'s'},...M('1','2'),{mode:'T',om:'t'}];
  const gentle = [{mode:'S'},{mode:'GT'},{mode:'T'}];
  const speeds = ['s','1','2','t'].map(om => ({om}));
  const AG = {mode:'AG'}, P = {mode:'P'};
  const cases = [
    [['AC2889','AC3259','AC5659','AC5660'], M('s','1','2','3','t'), P],
    [['AC2936','AC2939','AC2958','AC2959'], gentle, AG],
    [['AC3033','AC3036','AC3039','AC3055','AC3059','AC3854','AC3858','AC4236'], two, AG],
    [['AC3836'], [two[0],two[3]], {mode:'AG',om:'1'}],
    [['AC4550','AC4558'], speeds, {mode:'AG',om:'a'}]
  ];
  for (const [models, steps, auto] of cases) for (const model of models) await t.test(model, async t => {
    const state = {...older(model, 'AG', '1'),...auto};
    const h = await home(t, state);
    assert.equal(await h.get(C.TargetAirPurifierState), 1);
    for (const [i, step] of steps.entries()) {
      assert.deepEqual(await h.set(C.RotationSpeed, Math.round(100 * (i + 1) / steps.length)), [step]);
      const read = translate({...state,...step});
      assert.deepEqual([read.om,read.mode], [String(i + 1),'M']);
    }
    assert.deepEqual(await h.set(C.TargetAirPurifierState, 1), [auto]);
    assert.deepEqual(await h.set(C.Active, 0), [{pwr:'0'}]);
    assert.deepEqual(await h.set(C.Active, 1), [{pwr:'1'}]);
  });
});

test('the AC0651, AC0650 and AMF765 use their own fan speeds', async t => {
  for (const [model, steps] of [['AC0651',[17,1,18]],['AC0650',[17,1,18]],['AMF765',[17,1,2,3,4,5,6,7,8,9,10,18]]]) {
    const h = await home(t, numbered(model + '/10', 18));
    for (const [i, D0310C] of steps.entries()) {
      assert.deepEqual(await h.set(C.RotationSpeed, Math.round(100 * (i + 1) / steps.length)), [{D0310C}]);
      assert.equal(validateStatus(translate(numbered(model, D0310C))).steps, steps.length);
    }
    // The AC0650 has no automatic mode, so Apple Home must not offer it.
    const {validValues} = h.air.getCharacteristic(C.TargetAirPurifierState).props;
    assert.deepEqual(validValues, model === 'AC0650' ? [0] : [0, 1]);
  }
});

test('other automatic modes read as automatic, and allergy mode as manual', () => {
  const read = (...state) => { const s = translate(older(...state)); return [s.mode,s.om]; };
  assert.deepEqual(read('AC4550','F','a'), ['P','other']);
  assert.deepEqual(read('AC4550','AG','2'), ['M','3']);
  assert.deepEqual(read('AC5659','B','2'), ['P','other']);
  assert.deepEqual(read('AC2889','A','2'), ['M','other']);
});

test('allergy mode is sent only to models that have it', async () => {
  for (const [model, expected] of [['AC4550',{mode:'A',om:'a'}],['AC2889',{mode:'A'}],['AC3033',{mode:'M',om:'2'}]]) {
    const writes = [];
    const client = adapt({status: async () => older(model,'M','2'), write: async v => { writes.push(v); }});
    await client.write({mode:'A'});
    assert.deepEqual(writes, [expected]);
  }
});

test('an AC1214 is switched on first and passes through allergy mode', async t => {
  const sent = [];
  const client = adapt({status: async () => older('AC1214','P','1'), write: async v => { sent.push([v, performance.now()]); }});
  await client.write({pwr:'1'});
  await client.write({mode:'M',om:'3'});
  await client.write({mode:'M',om:'5'});
  assert.deepEqual(sent.map(([v]) => v), [{pwr:'1'},{mode:'A'},{mode:'M',om:'2'},{mode:'M',om:'t'}]);
  assert.ok(sent[1][1] - sent[0][1] > 900 && sent[2][1] - sent[1][1] > 900);
});

test('over HTTP the firmware details name the model', async () => {
  const writes = [];
  let asked = 0, fail = true;
  const {modelid, ...state} = older('AC2889','P','1');
  const client = adapt({status: async () => state, write: async v => { writes.push(v); },
    firmware: async () => { asked++; if (fail) throw Error('busy'); return {modelid}; }});
  assert.equal((await client.status()).steps, undefined);
  assert.equal((await client.status()).steps, undefined);
  assert.equal(asked, 1);
  fail = false;
  await client.firmware();
  assert.equal((await client.status()).steps, 5);
  await client.write({mode:'M',om:'1'});
  assert.deepEqual(writes, [{mode:'M',om:'s'}]);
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
  assert.ok(Math.abs(await first.get(C.RotationSpeed) - 56) < 0.01);
  const restored = restart(first.accessory);
  const again = await home(t, numbered('AC2210/10', 3), restored);
  assert.equal(again.accessory, restored);
  assert.ok(Math.abs(again.air.getCharacteristic(C.RotationSpeed).props.minStep - 14) < 0.01);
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

test('the list of models and the badges match the commands in the plugin', () => {
  const {readFileSync} = require('node:fs');
  const read = file => readFileSync(require.resolve('../' + file), 'utf8');
  const rows = [...read('MODELS.md').matchAll(/^\| ((?:AC|AMF)\d+) \| [^|]+ \| (Yes|No) \|/gm)];
  const listed = rows.map(([, model]) => model);
  // These two use the standard commands, so the plugin has no entry for them.
  const known = new Set(['AC2729', 'AC3829', ...read('dist/models.js').match(/\b(AC\d{4}|AMF\d{3})\b/g)]);
  assert.deepEqual(listed, [...known].sort());
  const badge = label => Number(read('README.md').match(new RegExp('label=' + label + '%20models&message=(\\d+)'))[1]);
  assert.equal(badge('compatible'), rows.length);
  assert.equal(badge('confirmed'), rows.filter(([, , confirmed]) => confirmed === 'Yes').length);
});
