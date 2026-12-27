import {createSocket} from 'node:dgram';
import {networkInterfaces} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {protocols} from './client';
import {translate} from './models';
import {readFields, validateStatus} from './readings';

type Found = {ip: string, protocol: string, model?: string};

const privateAddress = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const virtual = /^(docker|veth|virbr|br-[\da-f]{12}$)/;
const parallel = 128;

// Every address next to this computer: at most 254 for each network.
export function homeAddresses(interfaces = networkInterfaces()) {
  const own = new Set<string>();
  const found = new Set<string>();
  for (const [name, list = []] of Object.entries(interfaces)) {
    for (const {address, netmask, family, internal} of list) {
      if (family !== 'IPv4' || internal || virtual.test(name) || !privateAddress.test(address)) continue;
      own.add(address);
      const [a, b, c, d] = address.split('.').map(Number);
      const size = 256 - Number(netmask.split('.')[3]);
      const first = d - d % size;
      for (let last = first + 1; last < first + size - 1; last++) found.add([a, b, c, last].join('.'));
    }
  }
  return [...found].filter(ip => !own.has(ip));
}

// Older HTTP models answer this search themselves, also from outside the addresses above.
export async function callOut(wait = 3000): Promise<string[]> {
  const answers = new Set<string>();
  const socket = createSocket('udp4');
  socket.on('error', () => {}); // Without a network there are simply no answers.
  socket.on('message', (data, {address}) => {
    if (privateAddress.test(address) && /philips/i.test(data.toString())) answers.add(address);
  });
  const search = ['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 2',
    'ST: urn:philips-com:device:DiProduct:1', '', ''].join('\r\n');
  socket.send(search, 1900, '239.255.255.250', () => {});
  await delay(wait);
  socket.close();
  return [...answers];
}

// Only reads. Anything that does not answer like a purifier is left out.
async function identify(ip: string): Promise<Found | undefined> {
  const ask = async (protocol: string): Promise<Found> => {
    const client = protocols.get(protocol)!(ip);
    const status = validateStatus(translate(await client.status(AbortSignal.timeout(3500))));
    const model = status.modelid
      ?? await client.firmware?.(AbortSignal.timeout(3500)).then(f => readFields(f).modelid).catch(() => undefined);
    return {ip, protocol, model};
  };
  return ask('coap').catch(() => Promise.any([ask('http'), ask('plain_coap')])).catch(() => undefined);
}

async function identifyAll(ips: string[]) {
  const waiting = [...ips];
  const found: Found[] = [];
  await Promise.all(Array.from({length: Math.min(parallel, ips.length)}, async (_, n) => {
    await delay(n * 5); // Spread the first messages, so that a slow network does not drop them.
    for (let ip; (ip = waiting.shift());) {
      const purifier = await identify(ip);
      if (purifier) found.push(purifier);
    }
  }));
  return found;
}

export async function findPurifiers(saved: string[], nearby = homeAddresses(), answers = callOut()) {
  const known = new Set([...saved, ...nearby]);
  const found = await Promise.all([
    identifyAll(nearby.filter(ip => !saved.includes(ip))),
    answers.then(ips => identifyAll(ips.filter(ip => !known.has(ip))))
  ]);
  return found.flat().sort((a, b) => a.ip.localeCompare(b.ip, 'en', {numeric: true}));
}
