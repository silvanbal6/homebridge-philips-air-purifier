const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');
const root = resolve(__dirname, '..');

function confirm(t, issue) {
  const dir = mkdtempSync(join(tmpdir(), 'air-confirm-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const read = file => readFileSync(join(dir, file), 'utf8');
  writeFileSync(join(dir, 'MODELS.md'), readFileSync(join(root, 'MODELS.md'), 'utf8').replaceAll('| Yes |', '| No |'));
  copyFileSync(join(root, 'README.md'), join(dir, 'README.md'));
  writeFileSync(join(dir, 'out'), '');
  writeFileSync(join(dir, 'event'), JSON.stringify({issue}));
  const run = () => spawnSync(process.execPath, [join(root, '.github/confirm.mjs')], {cwd: dir,
    env: {...process.env, GITHUB_EVENT_PATH: join(dir, 'event'), GITHUB_OUTPUT: join(dir, 'out')}}).status;
  return {run, read};
}

test('confirming a model updates the list and the badge once', t => {
  const {run, read} = confirm(t, {title: 'Model works', body: '### Model\n\nac3829/10\n\n### Firmware\n\nAC2729'});
  assert.equal(run(), 0);
  assert.deepEqual(read('MODELS.md').match(/^\| \w+ \|[^|]+\| Yes \|/gm).map(r => r.slice(2, 8)), ['AC3829']);
  assert.match(read('README.md'), /label=confirmed%20models&message=1&color=brightgreen/);
  assert.equal(run(), 0);
  assert.equal(read('out'), 'model=AC3829\nmodel=\n');
});

test('an issue cannot confirm an unknown model or add its own text', t => {
  for (const body of ['### Model\n\nAC9999', '### Model\n\n$(id)|Yes', '', null]) {
    const {run, read} = confirm(t, {title: 'Model works', body});
    assert.equal(run(), 1);
    assert.equal(read('out'), '');
    assert.doesNotMatch(read('MODELS.md'), /\| Yes \|/);
  }
});
