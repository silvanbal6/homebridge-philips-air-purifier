import {createCipheriv, createDecipheriv, createDiffieHellman, randomBytes, randomInt} from 'node:crypto';
import {createSocket} from 'node:dgram';
import {addAbortListener} from 'node:events';
import {CoAPClient} from 'air-coap';
import {generate, parse, NamedOption} from 'coap-packet';
import type {Status} from './deviceTypes';
import {readResponse} from './httpResponse';
import {resend} from './resend';

export type Values = Record<string, string | boolean | number>;
export interface Client {
  status(signal?: AbortSignal): Promise<Status>;
  firmware?(signal: AbortSignal): Promise<Status>;
  filters?(signal: AbortSignal): Promise<Status>;
  observe?(signal: AbortSignal): AsyncIterable<Status>;
  write(values: Values, signal?: AbortSignal): Promise<void>;
}

// Philips HTTP protocol parameters from philips-air 0.6.0 (see LICENSE-http).
export const G = 'A4D1CBD5C3FD34126765A442EFB99905F8104DD258AC507FD6406CFF14266D31266FEA1E5C41564B777E690F5504F213160217B4B01B886A5E91547F9E2749F4D7FBD7D3B9A92EE1909D0D2263F80A76A6A24C087A091F531DBF0A0169B6A28AD662A4D18E73AFA32D779D5918D08BC8858F4DCEF97C2A24855E6EEB22B3B2E5';
export const P = 'B10B8F96A080E01DDE92DE5EAE5D54EC52C99FBCFB06A3C69A6A9DCA52D23B616073E28675A23D189838EF1E2EE652C013ECB4AEA906112324975C3CD49B83BFACCBDD7D90C4BD7098488E9C219A73724EFFD6FAE5644738FAA31A4FF55BCCC0A151AF5F0DC8B4BD45BF37DF365C1A65E68CFDA76D4DA708DF1FB2BC2E4A4371';

export function http(host: string, timeout: number): Client {
  let key: Buffer | undefined;
  async function request(path: string, signal: AbortSignal, body?: string) {
    const response = await fetch('http://' + host + '/di/v1/products/' + path, {
      method: body ? 'PUT' : 'GET', body, redirect: 'error', signal,
      headers: {'Content-Type': 'application/json'}
    });
    return readResponse(response);
  }

  async function session(signal: AbortSignal) {
    if (key) return key;
    const dh = createDiffieHellman(P, 'hex', G, 'hex');
    const diffie = dh.generateKeys('hex');
    const reply = JSON.parse(await request('0/security', signal, JSON.stringify({diffie})));
    const secret = dh.computeSecret(reply.hellman, 'hex').subarray(0, 16);
    const unwrap = createDecipheriv('aes-128-cbc', secret, Buffer.alloc(16));
    unwrap.setAutoPadding(false);
    key = Buffer.concat([unwrap.update(Buffer.from(reply.key, 'hex')), unwrap.final()]).subarray(0, 16);
    return key;
  }

  // A restarted purifier forgets the key, so a failure with a saved one gets a second try.
  async function withKey<T>(signal: AbortSignal, run: (key: Buffer) => Promise<T>): Promise<T> {
    const saved = key !== undefined;
    try {
      return await run(await session(signal));
    } catch (error) {
      key = undefined;
      if (!saved || signal.aborted) throw error;
      return withKey(signal, run);
    }
  }

  const read = (path: string, signal = AbortSignal.timeout(timeout)) => withKey(signal, async secret => {
    const decipher = createDecipheriv('aes-128-cbc', secret, Buffer.alloc(16));
    const data = Buffer.from(await request(path, signal), 'base64');
    return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).subarray(2).toString());
  });

  return {
    status: signal => read('1/air', signal),
    firmware: signal => read('0/firmware', signal),
    filters: signal => read('1/fltsts', signal),
    write: (values, signal = AbortSignal.timeout(timeout)) => withKey(signal, async secret => {
      const cipher = createCipheriv('aes-128-cbc', secret, Buffer.alloc(16));
      const body = Buffer.concat([cipher.update('AA' + JSON.stringify(values)), cipher.final()]);
      await request('1/air', signal, body.toString('base64'));
    })
  };
}

export function encrypted(host: string, timeout: number, port = 5683): Client {
  // Commands set absolute values, so a purifier may safely receive the same one twice.
  const connect = (signal: AbortSignal) =>
    resend(signal, s => CoAPClient.create({host, signal: s, port}), unused => unused.shutdown());
  async function exchange(values?: Values, signal = AbortSignal.timeout(timeout)) {
    await using resources = new AsyncDisposableStack();
    const client = await connect(signal);
    resources.defer(() => client.shutdown());
    if (!values) return (await resend(signal, s => client.getStatus({signal: s}))).status;
    if (!await resend(signal, s => client.setControlValues(values, {signal: s, retryCount: 1}))) {
      throw Error('Command rejected');
    }
    return {};
  }
  return {
    async *observe(signal) {
      await using resources = new AsyncDisposableStack();
      const client = await connect(signal);
      resources.defer(() => client.shutdown());
      // Each copy is its own observation. Keep the first to answer and end the others.
      const open = async (attempt: AbortSignal) => {
        const own = new AbortController();
        using _ = addAbortListener(attempt, () => own.abort());
        const stream = client.observeStatus({signal: AbortSignal.any([signal, own.signal])});
        const {value} = await stream.next();
        return {value, stream, end: () => own.abort()};
      };
      const {value, stream, end} = await resend(signal, open, unused => unused.end());
      try {
        if (value) yield value;
        yield* stream;
      } finally {
        end();
      }
    },
    status: signal => exchange(undefined, signal),
    async write(values, signal) { await exchange(values, signal); }
  };
}

export function plain(host: string, timeout: number, port = 5683): Client {
  async function exchange(values?: Values, signal = AbortSignal.timeout(timeout)): Promise<Status> {
    signal.throwIfAborted();
    await using socket = createSocket('udp4');
    const token = randomBytes(4);
    const options: NamedOption[] = [];
    if (!values) options.push({name: 'Observe', value: Buffer.alloc(0)});
    for (const part of ['sys', 'dev', values ? 'control' : 'status']) {
      options.push({name: 'Uri-Path', value: Buffer.from(part)});
    }
    const messageId = randomInt(65536);
    let timer: NodeJS.Timeout | undefined;
    const packet = generate({
      token, options, code: values ? 'POST' : 'GET', confirmable: true, messageId,
      payload: values ? Buffer.from(JSON.stringify({state: {desired: values}})) : undefined
    });
    const {promise, resolve, reject} = Promise.withResolvers<Status>();
    using _ = addAbortListener(signal, () => reject(signal.reason));
    socket.on('error', reject);
    socket.on('message', data => {
      try {
        const reply = parse(data);
        // An empty acknowledgement means the reply follows, so stop resending.
        if (reply.ack && reply.messageId === messageId) clearTimeout(timer);
        if (!reply.token.equals(token)) return;
        if (reply.confirmable) socket.send(generate({code: '0.00', ack: true, messageId: reply.messageId}));
        if (!reply.code.startsWith('2.')) throw Error('CoAP ' + reply.code);
        const body = JSON.parse(reply.payload.toString());
        if (values && body.status !== 'success') throw Error('Command rejected');
        resolve(values ? {} : body.state.reported);
      } catch (error) { reject(error); }
    });
    // RFC 7252 confirmable requests repeat the same message ID with doubling waits.
    const send = (wait: number) => {
      if (signal.aborted) return;
      socket.send(packet);
      if (wait <= 8000) timer = setTimeout(() => send(wait * 2), wait);
    };
    try {
      // Without a network route, connect passes an error to this callback.
      socket.connect(port, host, ((error?: Error) => error ? reject(error) : send(1000)) as () => void);
      return await promise;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    status: signal => exchange(undefined, signal),
    async write(values, signal) { await exchange(values, signal); }
  };
}

export const protocols = new Map<string, (ip: string, timeout: number) => Client>([
  ['http', http],
  ['coap', encrypted],
  ['plain_coap', plain]
]);
