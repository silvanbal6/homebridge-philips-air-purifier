const test = require('node:test');
const assert = require('node:assert/strict');
const {airReading,remainingPercent,label} = require('../dist/readings');
const {timeoutMs} = require('../dist/configTypes');

test('filter percentages require valid matching totals', () => {
  assert.equal(remainingPercent(700,1000),70);
  assert.equal(remainingPercent(1,1000),1);
  assert.equal(remainingPercent(0,1000),0);
  for (const pair of [[0,0],[100],[500,20],[-1,100],[2,NaN]]) assert.equal(remainingPercent(...pair),undefined);
});

test('a purifier gets 30 seconds to answer unless the settings say otherwise', () => {
  assert.deepEqual([undefined, 5, 90].map(timeoutMs), [30000, 5000, 60000]);
});

test('invalid accessory metadata is ignored', () => {
  assert.equal(label(' AC2729 '),'AC2729');
  for (const bad of [null, 3,'','x'.repeat(65),'12\0x']) assert.equal(label(bad),undefined);
});

test('configuration rejects duplicate identities, bad protocols and ambiguous switches', () => {
  const {validDevices} = require('../dist/configTypes');
  const first = {name:'Air',ip:'192.168.1.1',id:'one'};
  const second = {name:'Air',ip:'192.168.1.2',id:'two'};
  assert.equal(validDevices([first,second]),true);
  for (const change of [{protocol:'missing'}, {id:'one'}, {ip:first.ip}, {ip:'invalid'}, {filters:'false'}]) {
    assert.equal(validDevices([first,{...second,...change}]),false);
  }
});

test('both models and unidentified purifiers use the same PM2.5 bands', () => {
  for (const modelid of ['AC2729','AC3829/10',undefined]) {
    const values = [0,12,12.1,13,35,36,55,56,1000];
    const ratings = values.map(pm25 => airReading({modelid,pm25,iaql:12}).rating);
    assert.deepEqual(ratings,[2,2,3,3,3,4,4,5,5]);
    assert.deepEqual(airReading({modelid,pm25:56,iaql:1}),{rating:5,pm25:56,fault:false});
  }
});

test('missing PM2.5 uses IAI without inventing a concentration', () => {
  const values = Array.from({length:12},(_,i) => airReading({iaql:i+1}));
  assert.deepEqual(values.map(v=>v.rating),[2,2,2,3,3,3,4,4,4,5,5,5]);
  assert.ok(values.every(v => v.pm25 === undefined && !v.fault));
  assert.equal(airReading({}).rating,0);
});

test('invalid PM2.5 falls back and flags the bad measurement', () => {
  for (const pm25 of [-1,65535,Infinity,NaN,'7']) {
    assert.deepEqual(airReading({pm25,iaql:6}),{rating:3,pm25:undefined,fault:true});
  }
  assert.equal(airReading({iaql:99,pm25:-1}).rating,0);
});

test('readings outside their range are marked unusable', () => {
  const {validateStatus} = require('../dist/readings');
  const s = validateStatus({pwr:'1',rh:101,wl:-1,rhset:45,iaql:13,pm25:1001});
  for (const key of ['rh','wl','rhset','iaql','pm25']) assert.ok(Number.isNaN(s[key]), key);
  const ok = {pwr:'1',rh:45,wl:0,rhset:60,iaql:1,pm25:1000};
  for (const [key, value] of Object.entries(ok)) assert.equal(validateStatus(ok)[key], value);
});

test('settings copied from the original plugin keep working', () => {
  const {protocolOf} = require('../dist/configTypes');
  assert.deepEqual([undefined,'','http_legacy','http','coap'].map(protocol => protocolOf({protocol})),
    ['http','http','http','http','coap']);
});
