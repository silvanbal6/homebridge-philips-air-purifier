const test = require('node:test');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {createSocket} = require('node:dgram');
const {setTimeout: delay} = require('node:timers/promises');
const {parse, generate} = require('coap-packet');
const {EncryptedCoap, encrypt, decrypt} = require('../dist/encryptedCoap');
const host = '127.0.0.1';
const status = values => encrypt('0000B000', JSON.stringify({state: {reported: values}}));
const observe = number => ({name: 'Observe', value: Buffer.from([number])});

// answer(path, request, send) plays the purifier after the counter exchange.
async function purifier(t, answer, counter = '0000A1B1') {
  const socket = createSocket('udp4');
  socket.bind(0, host);
  await once(socket, 'listening');
  const seen = [];
  socket.on('message', (data, peer) => {
    const request = parse(data);
    const path = request.options.filter(o => o.name === 'Uri-Path').at(-1)?.value.toString();
    seen.push({...request, path});
    if (!path) return;
    const send = (payload, options = [], extra = {}) => socket.send(generate({token: request.token,
      messageId: request.messageId, ack: true, code: '2.05', options, payload: Buffer.from(payload), ...extra}), peer.port, host);
    if (path === 'sync') send(counter);
    else answer(path, request, send, data => socket.send(data, peer.port, host));
  });
  const signal = AbortSignal.timeout(3000);
  const connection = await EncryptedCoap.open(host, socket.address().port, signal);
  t.after(() => { connection.close(); socket.close(); });
  return {connection, seen, signal};
}

test('encryption matches a message made by air-coap 0.1.0', () => {
  const message = '0000A1B2FD5519DA8BF35555588BFFBB264E24B29299A38F169ECB56A421D7C29985C5CD718688966ED9704D64C00BAD901BBE97';
  assert.equal(encrypt('0000A1B2', '{"pwr": "1"}'), message);
  assert.equal(decrypt(message), '{"pwr": "1"}');
  assert.throws(() => decrypt(message.replace('FD', 'FE')), /Damaged/);
});

test('commands use the next counter and the exact text purifiers expect', async t => {
  const {connection, seen, signal} = await purifier(t, (path, request, send) => send('{"status":"success"}'), 'FFFFFFFF');
  await connection.write({pwr: '1', D0310C: 17}, signal);
  const payload = seen.at(-1).payload.toString();
  assert.equal(payload.slice(0, 8), '00000000');
  assert.equal(decrypt(payload),
    '{"state": {"desired": {"CommandType": "app", "DeviceId": "", "EnduserId": "", "pwr": "1", "D0310C": 17}}}');
});

test('a refused command gets one retry with a new counter', async t => {
  let refusals = 1;
  const {connection, seen, signal} = await purifier(t, (path, request, send) =>
    send(`{"status":"${refusals-- > 0 ? 'failed' : 'success'}"}`));
  await connection.write({pwr: '1'}, signal);
  assert.deepEqual(seen.map(s => s.path), ['sync', 'control', 'sync', 'control']);
  refusals = 2;
  await assert.rejects(connection.write({pwr: '1'}, signal), /rejected/);
});

test('a status that arrives in blocks is put back together', async t => {
  const values = {pwr: '1', name: 'Zoë 空气', extra: 'x'.repeat(300)};
  const text = status(values);
  const {connection, signal} = await purifier(t, (path, request, send) => {
    const asked = request.options.find(o => o.name === 'Block2')?.value;
    const index = asked ? asked[0] >> 4 : 0;
    const more = (index + 1) * 256 < text.length ? 8 : 0;
    send(text.slice(index * 256, (index + 1) * 256), [{name: 'Block2', value: Buffer.from([index << 4 | more | 4])}]);
  });
  assert.deepEqual(await connection.status(signal), values);
});

test('live updates skip old and damaged packets and are confirmed', async t => {
  const {connection, seen, signal} = await purifier(t, async (path, request, send, raw) => {
    send(status({n: 1}), [observe(10)]);
    raw(Buffer.from('damaged'));
    for (const [number, n] of [[12, 2], [11, 0], [13, 3], [14, 4]]) {
      await delay(20);
      send(status({n}), [observe(number)], {ack: false, confirmable: true, messageId: 1000 + number});
    }
  });
  const values = [];
  for await (const {n} of connection.observe(signal)) if (values.push(n) === 3) break;
  assert.deepEqual(values, [1, 2, 3]);
  await delay(60);
  // The last update came after we stopped listening, so it is refused.
  assert.deepEqual(seen.filter(s => s.code === '0.00').map(s => [s.messageId, s.ack, s.reset]),
    [[1012, true, false], [1011, true, false], [1013, true, false], [1014, false, true]]);
});

test('a lost block and an unreadable update do not stop live updates', async t => {
  const long = status({n: 2, extra: 'x'.repeat(100)});
  let lost = false;
  const {connection, signal} = await purifier(t, async (path, request, send) => {
    if (request.options.some(o => o.name === 'Block2')) {
      if (lost) send(long.slice(256), [{name: 'Block2', value: Buffer.from([1 << 4 | 4])}]);
      lost = true;
      return;
    }
    send(status({n: 1}), [observe(1)]);
    await delay(20);
    send('unreadable', [observe(2)]);
    await delay(20);
    send(long.slice(0, 256), [observe(3), {name: 'Block2', value: Buffer.from([8 | 4])}]);
  });
  const values = [];
  for await (const {n} of connection.observe(signal)) if (values.push(n) === 2) break;
  assert.deepEqual(values, [1, 2]);
  assert.ok(lost);
});

test('errors, refusals, closing and deadlines end a request', async t => {
  let mode = 'error';
  const {connection, signal} = await purifier(t, (path, request, send, raw) => {
    if (mode === 'error') send('', [], {code: '4.04'});
    if (mode === 'reset') raw(generate({code: '0.00', reset: true, messageId: request.messageId}));
  });
  await assert.rejects(connection.status(signal), /4\.04/);
  mode = 'reset';
  await assert.rejects(connection.status(signal), /refused/);
  mode = 'silent';
  await assert.rejects(connection.status(AbortSignal.timeout(50)), {name: 'TimeoutError'});
  const waiting = assert.rejects(connection.status(signal), /closed/);
  await delay(20);
  connection.stopAll(Error('closed'));
  await waiting;
});
