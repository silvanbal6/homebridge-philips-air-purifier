const test = require('node:test');
const {describe} = test;
const assert = require('node:assert/strict');
const {setTimeout: delay} = require('node:timers/promises');
const {encrypt} = require('../dist/encryptedCoap');
const {encrypted} = require('../dist/client');
const {adapt} = require('../dist/models');
const {Session} = require('../dist/session');
const {coapPurifier, host} = require('./helpers/purifier.cjs');

// Like the AC2729: answers a sync at once, but sends its status only when something changes.
async function quiet(t, {interval = 200, timeout = 300} = {}) {
  const purifier = {syncs: 0, requests: 0, online: true, pwr: [], offline: 0, notes: [], ports: new Set()};
  let listener;
  let number = 0;
  const {port, socket} = await coapPurifier(t, (path, request, send) => {
    if (!purifier.online) return;
    if (path === 'sync') { purifier.syncs++; send('00000001'); }
    if (path === 'status') { purifier.requests++; listener = send; }
  });
  socket.on('message', (_, peer) => purifier.ports.add(peer.port));
  purifier.update = (pwr, text) => listener?.(text ?? encrypt('00000002', JSON.stringify({state: {reported: {pwr}}})),
    [{name: 'Observe', value: Buffer.from([++number])}], {ack: false, messageId: number});
  purifier.forget = () => { listener = undefined; };
  purifier.until = async (ready, ms = 8000) => {
    const end = performance.now() + ms;
    while (!ready()) {
      assert.ok(performance.now() < end, 'Timed out: ' + ready);
      await delay(10);
    }
  };
  const session = new Session(adapt(encrypted(host, port)), {interval, timeout, observe: true, filters: false,
    debug: note => purifier.notes.push(note), report: s => purifier.pwr.push(s.pwr), offline: () => purifier.offline++});
  t.after(() => session.stop());
  session.start();
  await purifier.until(() => purifier.requests);
  return purifier;
}

// These wait for real timers, so they run side by side.
describe('purifiers that send few updates', {concurrency: true}, () => {
  test('silence keeps the last reading and the same connection', async t => {
    const p = await quiet(t);
    p.update('1');
    await p.until(() => p.syncs >= 6);
    assert.deepEqual([p.pwr, p.offline, p.ports.size], [['1'], 0, 1]);
    p.update('0');
    await p.until(() => p.pwr.length === 2);
    assert.deepEqual(p.pwr, ['1', '0']);
    assert.ok(!p.notes.some(note => /failed|polling/.test(note)));
  });

  test('a first status that comes late is not an outage', async t => {
    const p = await quiet(t);
    await p.until(() => p.syncs >= 5);
    p.update('1');
    await p.until(() => p.pwr.length);
    assert.deepEqual([p.offline, p.ports.size], [0, 1]);
  });

  test('a purifier that forgets who listens gets a new request', async t => {
    const p = await quiet(t);
    p.update('1');
    await p.until(() => p.pwr.length);
    p.forget();
    const {requests} = p;
    await p.until(() => p.requests > requests);
    p.update('0');
    await p.until(() => p.pwr.length === 2);
    assert.equal(p.offline, 0);
  });

  test('a real outage is reported once and ends with the next status', async t => {
    const p = await quiet(t);
    p.update('1');
    await p.until(() => p.pwr.length);
    p.online = false;
    await p.until(() => p.offline);
    p.online = true;
    p.forget();
    const {requests} = p;
    await p.until(() => p.requests > requests);
    p.update('0');
    await p.until(() => p.pwr.length === 2);
    assert.equal(p.offline, 1);
  });

  test('a purifier that sends only unreadable updates does not count as available', async t => {
    const p = await quiet(t);
    p.update('1');
    await p.until(() => p.pwr.length);
    const timer = setInterval(() => p.update('', 'unreadable'), 20);
    t.after(() => clearInterval(timer));
    await p.until(() => p.offline, 20000);
    assert.deepEqual(p.pwr, ['1']);
  });
});

test('the connection check runs after a minute, also when polling is slower', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let checks = 0;
  const session = new Session({
    async *observe(signal) {
      yield {pwr: '1'};
      await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
    },
    async check() { checks++; }
  }, {interval: 600000, timeout: 30000, observe: true, filters: false, debug() {}, report() {}, offline() {}});
  t.after(() => session.stop());
  const settle = () => new Promise(setImmediate);
  session.start();
  await settle();
  t.mock.timers.tick(59999);
  await settle();
  assert.equal(checks, 0);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(checks, 1);
});
