const {once} = require('node:events');
const {createSocket} = require('node:dgram');
const {createDiffieHellman, createCipheriv, createDecipheriv, randomBytes} = require('node:crypto');
const {parse, generate} = require('coap-packet');
const {P, G} = require('../../dist/client');
const host = '127.0.0.1';

// answer(path, request, send, raw) plays a CoAP purifier. Empty packets are only recorded.
async function coapPurifier(t, answer, port = 0) {
  const socket = createSocket('udp4');
  socket.bind(port, host);
  await once(socket, 'listening');
  t.after(() => socket.close());
  const seen = [];
  socket.on('message', (data, peer) => {
    const request = parse(data);
    const path = request.options.filter(o => o.name === 'Uri-Path').at(-1)?.value.toString();
    seen.push({...request, path});
    const raw = packet => socket.send(packet, peer.port, host);
    const send = (payload, options = [], extra = {}) => raw(generate({token: request.token,
      messageId: request.messageId, ack: true, code: '2.05', options, payload: Buffer.from(payload), ...extra}));
    if (path) answer(path, request, send, raw);
  });
  return {seen, socket, port: socket.address().port};
}

// Replaces fetch with an HTTP purifier. forget() drops its key, like a restart does.
function httpPurifier(t) {
  let key;
  const purifier = {commands: [], exchanges: 0, forget() { key = undefined; }};
  const seal = (data, secret) => {
    const cipher = createCipheriv('aes-128-cbc', secret, Buffer.alloc(16));
    return Buffer.concat([cipher.update(data), cipher.final()]);
  };
  t.mock.method(global, 'fetch', async (url, {method, body, signal}) => {
    signal.throwIfAborted();
    if (url.endsWith('/security')) {
      purifier.exchanges++;
      const dh = createDiffieHellman(P, 'hex', G, 'hex');
      const hellman = dh.generateKeys('hex');
      key = randomBytes(16);
      const secret = dh.computeSecret(JSON.parse(body).diffie, 'hex').subarray(0, 16);
      return Response.json({hellman, key: seal(key, secret).toString('hex')});
    }
    if (!url.endsWith('/1/air')) throw Error('Unexpected address ' + url);
    if (!key) return new Response('', {status: 400});
    if (method === 'GET') return new Response(seal('AA{"pwr":"1"}', key).toString('base64'));
    const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16));
    purifier.commands.push(Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString());
    return new Response('');
  });
  return purifier;
}

module.exports = {coapPurifier, host, httpPurifier};
