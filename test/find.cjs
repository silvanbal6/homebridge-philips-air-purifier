const test = require('node:test');
const assert = require('node:assert/strict');
const {homeAddresses, findPurifiers} = require('../dist/find');
const {protocols} = require('../dist/client');

const net = (address, netmask = '255.255.255.0', more) => ({address, netmask, family: 'IPv4', internal: false, ...more});

test('only addresses on the own home network are searched', () => {
  const ips = homeAddresses({eth0: [net('192.168.1.10')], wlan0: [net('192.168.1.11')]});
  assert.equal(ips.length, 252);
  assert.ok(ips.includes('192.168.1.1') && ips.includes('192.168.1.254'));
  for (const ip of ['192.168.1.0', '192.168.1.255', '192.168.1.10', '192.168.1.11']) assert.ok(!ips.includes(ip), ip);
  // A large network is limited to the nearest addresses, and a small one is not exceeded.
  const large = homeAddresses({eth0: [net('10.0.7.5', '255.255.0.0')]});
  assert.equal(large.length, 253);
  assert.ok(large.every(ip => ip.startsWith('10.0.7.')));
  assert.deepEqual(homeAddresses({eth0: [net('10.0.0.9', '255.255.255.248')]}),
    ['10.0.0.10', '10.0.0.11', '10.0.0.12', '10.0.0.13', '10.0.0.14']);
  assert.deepEqual(homeAddresses({lo: [net('127.0.0.1', '255.0.0.0', {internal: true})], eth0: [net('8.8.8.8')],
    docker0: [net('172.17.0.1', '255.255.0.0')], vpn: [net('10.8.0.2', '255.255.255.255')],
    eth1: [{address: 'fd00::1', netmask: 'ffff::', family: 'IPv6', internal: false}]}), []);
});

test('the search reports each purifier once and leaves other devices and saved purifiers alone', async t => {
  const originals = [...protocols];
  t.after(() => { for (const [name, create] of originals) protocols.set(name, create); });
  const devices = {
    '10.0.0.2': {coap: {D01S05: 'AC2210/10', D03102: 1}, http: {pwr: '1', modelid: 'wrong'}},
    '10.0.0.10': {http: {pwr: '0'}, firmware: {modelid: 'AC2729/10'}},
    '10.0.0.3': {plain_coap: {pwr: '1'}},
    '10.0.0.4': {http: {title: 'Printer'}},
    '10.0.0.5': {coap: {pwr: '1'}},
    '10.9.9.9': {http: {pwr: '1', modelid: 'AC3829/10'}}
  };
  const asked = [];
  for (const name of protocols.keys()) protocols.set(name, ip => ({
    async status() {
      asked.push(ip + ' ' + name);
      if (!devices[ip]?.[name]) throw Error('no answer');
      return devices[ip][name];
    },
    firmware: name === 'http' ? async () => devices[ip].firmware ?? Promise.reject(Error('missing')) : undefined,
    write: assert.fail
  }));
  const nearby = Array.from({length: 254}, (_, n) => '10.0.0.' + (n + 1));
  const found = await findPurifiers(['10.0.0.5'], nearby, Promise.resolve(['10.9.9.9', '10.0.0.10', '10.0.0.5']));
  assert.deepEqual(found, [
    {ip: '10.0.0.2', protocol: 'coap', model: 'AC2210/10'},
    {ip: '10.0.0.3', protocol: 'plain_coap', model: undefined},
    {ip: '10.0.0.10', protocol: 'http', model: 'AC2729/10'},
    {ip: '10.9.9.9', protocol: 'http', model: 'AC3829/10'}
  ]);
  assert.ok(!asked.some(a => a.startsWith('10.0.0.5 ')));
  assert.deepEqual(asked.filter(a => a.startsWith('10.0.0.2 ')), ['10.0.0.2 coap']);
  assert.equal(new Set(asked).size, asked.length);
});
