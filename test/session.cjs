const test = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate: settle, setTimeout: delay} = require('node:timers/promises');
const {Session} = require('../dist/session');
const {validateStatus} = require('../dist/readings');

function options(overrides = {}) {
  return {timeout: 1000, interval: 60000, observe: true, filters: false,
    debug() {}, report() {}, offline() {}, ...overrides};
}

test('live status, interrupted observation, coalesced slider writes and shutdown', async () => {
  const events = [];
  const session = new Session({
    async *observe(signal) {
      yield {pwr: '0'};
      yield {pwr: '1'};
      await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
      events.push('closed');
    },
    async write(values) { events.push(values.om); }
  }, options({report: s => events.push(s.pwr)}));
  session.start();
  await settle();
  await Promise.all(['1','2','t'].map(om => session.write({om,mode:'M'})));
  session.stop();
  assert.deepEqual(events, ['0','1','closed','t']);
});

test('unsupported observation falls back to polling, filter errors do not mark purifier offline', async () => {
  const events = [];
  const session = new Session({
    async *observe() { throw Error('unavailable'); },
    async status() { return {pwr: 1}; },
    async filters() { throw Error('missing'); }
  }, options({filters:true, report:s=>events.push(s.pwr), reportFilters:f=>events.push(f), offline:()=>events.push('offline')}));
  session.start();
  await settle();
  session.stop();
  assert.deepEqual(events,[1,{}]);
});

test('queued commands expire before reaching the device and shutdown aborts reads', async () => {
  let writes = 0;
  let aborted = false;
  const session = new Session({
    async status(signal) {
      await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
      aborted = true;
      return {pwr: 1};
    },
    async write(values, signal) {
      writes++;
      try {
        await delay(500, undefined, {signal});
      } finally {
        // Simulate transport cleanup extending past the queued command's deadline.
        await delay(15);
      }
    }
  }, options({timeout: 30}));
  session.start();
  await settle();
  const result = await Promise.allSettled([session.write({pwr:'1'}),session.write({cl:true})]);
  assert.ok(aborted);
  assert.deepEqual(result.map(r=>r.status), ['rejected','rejected']);
  assert.equal(writes, 1);
  session.start();
  await settle();
  aborted = false;
  session.stop();
  await settle();
  assert.ok(aborted);
});

test('invalid sensors are isolated while invalid power rejects the response', () => {
  const status = validateStatus({pwr:1, rh:'bad', pm25:Infinity, iaql:4});
  assert.ok(Number.isNaN(status.rh) && Number.isNaN(status.pm25));
  assert.equal(status.iaql,4);
  for (const data of [null, {}, {pwr: 4}])
    assert.throws(() => validateStatus(data));
});

test('24 hours of simulated minute polls with transient outages recover without extra loops', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let polls = 0, failures = 0, updates = 0;
  const session = new Session({async status() {
    if (++polls % 60 === 0) throw Error('offline');
    return {pwr:1};
  }},options({offline:()=>failures++,report:()=>updates++}));
  session.start();
  for (let i=0; i<1440; i++) {
    await settle();
    t.mock.timers.tick(60000);
  }
  await settle();
  session.stop();
  t.mock.timers.tick(600000);
  await settle();
  assert.equal(polls,1441);
  assert.equal(failures,0);
  assert.equal(updates,1417);
});

test('command bursts stay bounded, drain and stop accepting work on shutdown', async () => {
  let writes = 0;
  const session = new Session({async write() { writes++; }}, options());
  const commands = Array.from({length:12},()=>session.write({cl:true}));
  await assert.rejects(session.write({pwr:'0'}), /queue full/);
  await Promise.all(commands);
  await session.write({cl:false});
  assert.equal(writes,13);
  session.stop();
  await assert.rejects(session.write({pwr:'0'}),/stopped/);
});
