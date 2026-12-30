import {createCipheriv, createDecipheriv, createHash, randomBytes, randomInt} from 'node:crypto';
import {createSocket} from 'node:dgram';
import {EventEmitter, on} from 'node:events';
import {generate, parse, NamedOption, Packet, ParsedPacket} from 'coap-packet';
import type {Values} from './client';
import type {Status} from './readings';
import {resend} from './resend';

// Encrypted CoAP as spoken by aioairctrl and air-coap (MIT, see LICENSE).
// A message is an 8-digit counter, the AES-128-CBC data and a SHA-256 digest, all in hex.
const hash = (type: string, text: string) => createHash(type).update(text).digest('hex').toUpperCase();

function secret(counter: string) {
  const derived = hash('md5', 'JiangPan' + counter);
  return [derived.slice(0, 16), derived.slice(16)] as const;
}

export function encrypt(counter: string, text: string) {
  const cipher = createCipheriv('aes-128-cbc', ...secret(counter));
  const body = counter + (cipher.update(text, 'utf8', 'hex') + cipher.final('hex')).toUpperCase();
  return body + hash('sha256', body);
}

export function decrypt(message: string) {
  const body = message.slice(0, -64);
  if (message.slice(-64) !== hash('sha256', body)) throw Error('Damaged CoAP message');
  const decipher = createDecipheriv('aes-128-cbc', ...secret(body.slice(0, 8)));
  return decipher.update(body.slice(8), 'hex', 'utf8') + decipher.final('utf8');
}

// CoAP numbers use as few bytes as possible, so zero is empty.
function encodeNumber(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes.subarray(Math.clz32(value) >> 3);
}

function numberOption(packet: ParsedPacket, name: string) {
  return packet.options.find(o => o.name === name)?.value.reduce((sum, byte) => sum * 256 + byte, 0);
}

// RFC 7641: notifications can arrive in the wrong order, and their 24-bit number wraps around.
type Mark = {number: number, time: number};
function isNewer(last: Mark, next: Mark) {
  const ahead = (next.number - last.number) & 0xFFFFFF;
  return (ahead > 0 && ahead < 0x800000) || next.time > last.time + 128000;
}

type Request = {signal: AbortSignal, payload?: string, observe?: boolean, block?: number};
type Exchange = {messageId: number, events: EventEmitter, stop: AbortController, renew?: () => Promise<void>};

// A status in blocks takes several requests. Give up on one before it holds back newer updates.
const readTimeout = 30000;

export class EncryptedCoap {
  private socket = createSocket('udp4');
  private exchanges = new Map<string, Exchange>();
  private messageId = randomInt(65536);
  private token = randomInt(65536);
  private counter = 0;

  private constructor(private host: string, private port: number) {
    this.socket.on('message', (data, from) => {
      if (from.address === host && from.port === port) this.receive(data);
    });
    this.socket.on('error', error => this.stopAll(error));
  }

  static async open(host: string, port: number, signal: AbortSignal) {
    const connection = new EncryptedCoap(host, port);
    try {
      await connection.sync(signal);
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  close() {
    this.stopAll(Error('CoAP connection closed'));
    this.socket.close();
  }

  [Symbol.dispose]() { this.close(); }

  async status(signal: AbortSignal) {
    return this.readStatus(await this.request('GET', 'status', {signal, observe: true}), signal);
  }

  async *observe(signal: AbortSignal): AsyncGenerator<Status> {
    let last: Mark | undefined;
    let unreadable = 0;
    for await (const packet of this.exchange('GET', 'status', {signal, observe: true})) {
      const number = numberOption(packet, 'Observe');
      const mark = {number: number ?? 0, time: Date.now()};
      if (number != null && last && !isNewer(last, mark)) continue;
      let status: Status | undefined;
      try {
        status = await this.readStatus(packet, AbortSignal.any([signal, AbortSignal.timeout(readTimeout)]));
        unreadable = 0;
      } catch (error) {
        signal.throwIfAborted();
        // One unreadable update is skipped. The next one replaces it.
        if (++unreadable === 3) throw error;
      }
      if (status) {
        yield status;
        last = mark;
      }
      if (number == null) throw Error('The purifier ended live updates');
    }
  }

  // Some purifiers send nothing for minutes when nothing changes, but always answer a sync.
  // They can forget who listens, for example after a restart, so ask for updates again.
  async check(signal: AbortSignal) {
    await resend(signal, s => this.sync(s));
    await [...this.exchanges.values()].findLast(e => e.renew)?.renew!();
  }

  // The purifier refuses a command when its counter differs, for example after a restart.
  async write(values: Values, signal: AbortSignal) {
    // Same spacing as the Philips app and Python clients.
    const fields = Object.entries({CommandType: 'app', DeviceId: '', EnduserId: '', ...values})
      .map(([key, value]) => JSON.stringify(key) + ': ' + JSON.stringify(value)).join(', ');
    const text = `{"state": {"desired": {${fields}}}}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await this.sync(signal);
      this.counter = (this.counter + 1) % 2 ** 32;
      const counter = this.counter.toString(16).toUpperCase().padStart(8, '0');
      const reply = await this.request('POST', 'control', {signal, payload: encrypt(counter, text)});
      if (JSON.parse(reply.payload.toString())?.status === 'success') return;
    }
    throw Error('Command rejected');
  }

  private async sync(signal: AbortSignal) {
    const payload = randomBytes(4).toString('hex').toUpperCase();
    const counter = (await this.request('POST', 'sync', {signal, payload})).payload.toString().trim();
    if (!/^[\dA-F]{1,8}$/i.test(counter)) throw Error('Invalid CoAP counter');
    this.counter = parseInt(counter, 16);
  }

  // RFC 7959: a long status arrives in blocks, and each next block needs its own request.
  private async readStatus(packet: ParsedPacket, signal: AbortSignal): Promise<Status> {
    const parts: Buffer[] = [];
    for (let length = 0; ;) {
      const block = numberOption(packet, 'Block2') ?? 0;
      const size = 2 ** ((block & 7) + 4);
      if ((block >> 4) * size !== length) throw Error('Unexpected CoAP block');
      parts.push(packet.payload);
      length += packet.payload.length;
      if (!(block & 8)) break;
      if (!packet.payload.length || length % size || length > 65536) throw Error('Invalid CoAP block');
      const next = length / size << 4 | block & 7;
      packet = await resend(signal, s => this.request('GET', 'status', {signal: s, block: next}));
    }
    return JSON.parse(decrypt(Buffer.concat(parts).toString())).state.reported;
  }

  private async request(method: 'GET' | 'POST', path: string, request: Request) {
    for await (const packet of this.exchange(method, path, request)) return packet;
    throw Error('No CoAP reply');
  }

  // Every request has its own token, which the purifier repeats in each reply.
  private async *exchange(code: 'GET' | 'POST', path: string, {signal, payload, observe, block}: Request) {
    const stop = new AbortController();
    const active = AbortSignal.any([signal, stop.signal]);
    active.throwIfAborted();
    const events = new EventEmitter();
    const replies = on(events, 'reply', {signal: active}) as AsyncIterable<[ParsedPacket]>;
    const token = encodeNumber(++this.token);
    const exchange: Exchange = {messageId: 0, events, stop};
    this.exchanges.set(token.toString('hex'), exchange);
    const options: NamedOption[] = ['sys', 'dev', path].map(part => ({name: 'Uri-Path', value: Buffer.from(part)}));
    if (observe) options.push({name: 'Observe', value: encodeNumber(0)});
    if (block != null) options.push({name: 'Block2', value: encodeNumber(block)});
    const transmit = () => {
      exchange.messageId = this.messageId = (this.messageId + 1) % 65536;
      return this.send({code, token, messageId: exchange.messageId, options, payload: payload ? Buffer.from(payload) : undefined});
    };
    // RFC 7641: repeating the request with the same token renews the observation.
    if (observe) exchange.renew = transmit;
    try {
      await transmit();
      for await (const [reply] of replies) {
        if (!reply.code.startsWith('2.')) throw Error('CoAP ' + reply.code);
        yield reply;
      }
    } catch (error) {
      active.throwIfAborted();
      throw error;
    } finally {
      this.exchanges.delete(token.toString('hex'));
      stop.abort();
    }
  }

  private receive(data: Buffer) {
    let packet: ParsedPacket;
    try {
      packet = parse(data);
    } catch { return; }
    const {messageId, confirmable} = packet;
    const answer = (type: 'ack' | 'reset') => {
      this.send({code: '0.00', messageId, [type]: true}).catch(() => {});
    };
    if (packet.reset) {
      for (const exchange of this.exchanges.values()) {
        if (exchange.messageId === messageId) exchange.stop.abort(Error('The purifier refused the request'));
      }
      return;
    }
    const exchange = packet.code === '0.00' ? undefined : this.exchanges.get(packet.token.toString('hex'));
    // A reset tells the purifier to stop sending updates that nobody uses.
    if (confirmable) answer(exchange ? 'ack' : 'reset');
    exchange?.events.emit('reply', packet);
  }

  private send(packet: Packet) {
    return new Promise<void>((resolve, reject) => {
      this.socket.send(generate(packet), this.port, this.host, error => error ? reject(error) : resolve());
    });
  }

  private stopAll(error: Error) {
    for (const {stop} of this.exchanges.values()) stop.abort(error);
  }
}
