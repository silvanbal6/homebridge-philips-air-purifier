const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {readResponse} = require('../dist/httpResponse');
const {readSnapshot, statsFile, Metrics} = require('../dist/metrics');
const {deviceAddress} = require('../dist/configTypes');
const {validateStatus} = require('../dist/readings');

test('HTTP bounds apply to declared and streamed response sizes', async () => {
  assert.equal(await readResponse(new Response('ok')), 'ok');
  assert.equal(await readResponse(new Response(null, {status:204})), '');
  await assert.rejects(readResponse(new Response('private', {status:503})), /^Error: HTTP 503$/);
  await assert.rejects(readResponse(new Response('short',{headers:{'Content-Length':'70000'}})), /too large/);
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(16384)); },
    cancel() { cancelled = true; }
  });
  await assert.rejects(readResponse(new Response(body)), /too large/);
  assert.ok(cancelled);
});

test('target validation excludes malformed, unspecified, link-local and multicast addresses', () => {
  for (const address of [null, {},'0.0.0.0','169.254.1.1','224.0.0.1','255.255.255.255','example.org'])
    assert.equal(deviceAddress(address),false);
  assert.ok(deviceAddress('192.168.10.55'));
});

test('status projection drops unrelated and non-scalar device data', () => {
  assert.deepEqual(validateStatus({pwr:'0',modelid:{bad:true},cl:[],om:{},serial:'bad\nname',extra:'unused'}),{pwr:'0'});
  assert.deepEqual(validateStatus({pwr:1,cl:false,rh:42,flttotal0:300}),{pwr:1,cl:false,rh:42,flttotal0:300});
});

test('diagnostic snapshots are private, bounded and reject symbolic links', async t => {
  const root = await fs.mkdtemp(join(tmpdir(),'air-metrics-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const ip = '192.168.1.10';
  const file = statsFile(root,ip);
  const metrics = new Metrics(root,ip,assert.fail);
  metrics.record('poll',5);
  await metrics.flush();
  assert.equal((await readSnapshot(root,ip)).updates,1);
  assert.equal((await fs.stat(file)).mode & 0o777,0o600);
  await fs.writeFile(file,' '.repeat(5000));
  await assert.rejects(readSnapshot(root,ip),/Invalid diagnostics snapshot/);
  await fs.unlink(file);
  const separate = join(root,'other');
  await fs.writeFile(separate,'{}');
  await fs.symlink(separate,file);
  await assert.rejects(readSnapshot(root,ip));
  metrics.record('stopped');
  await metrics.flush();
  assert.equal(await fs.readFile(separate,'utf8'),'{}');
  assert.equal((await readSnapshot(root,ip)).mode,'Stopped');
});
