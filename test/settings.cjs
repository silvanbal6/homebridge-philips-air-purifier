const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const {validDevices} = require('../dist/configTypes');

test('the settings page and the plugin accept the same purifiers', () => {
  // The page keeps waiting for Homebridge, so only its functions are used.
  const page = vm.createContext({TextEncoder, document: {}, homebridge: {getPluginConfig: () => new Promise(() => {})}});
  vm.runInContext(readFileSync(join(__dirname, '../homebridge-ui/public/app.js'), 'utf8'), page);
  const accepted = device => Object.values(page.problems({device})).every(problem => !problem);
  const good = {name: 'Air', ip: '10.0.0.1'};
  const cases = [
    ...['192.168.1.55', '192.168.01.55', '169.254.1.1', '0.1.1.1', '223.255.255.255', '224.0.0.1', '256.1.1.1', '1.2.3', '::1', '']
      .map(ip => ({...good, ip})),
    ...['Zoë', '  Air ', ' ', 'x'.repeat(64), 'x'.repeat(65), '空'.repeat(21), '空'.repeat(22), 'a\u202ab', 'a\tb']
      .map(name => ({...good, name})),
    ...['a-B_1', 'a b', 'é', '', 'x'.repeat(64), 'x'.repeat(65)].map(id => ({...good, id}))
  ];
  for (const device of cases) assert.equal(accepted(device), validDevices([device]), JSON.stringify(device));
});
