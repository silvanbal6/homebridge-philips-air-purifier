const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const root = resolve(__dirname, '..');
const {version} = require('../package.json');
const notes = v => spawnSync(process.execPath, ['.github/notes.mjs', v], {cwd: root, encoding: 'utf8'});

test('the version is the same everywhere and has a list of changes', () => {
  const lock = require('../package-lock.json');
  assert.deepEqual([lock.version, lock.packages[''].version], [version, version]);
  const readme = readFileSync(resolve(root, 'README.md'), 'utf8');
  assert.ok(readme.includes(`label=${version.includes('-') ? 'dev' : 'latest'}&message=${version}&`));
  assert.deepEqual([...new Set(readme.match(/(?<=air-purifier-)[^/]+(?=\.tgz)/g))], [version]);
  const {status, stdout} = notes(version);
  assert.equal(status, 0);
  assert.ok(stdout.trim());
  assert.doesNotMatch(stdout, /^## /m);
});

test('a version without a list of changes cannot be released', () => {
  assert.equal(notes('0.0.0').status, 1);
});
