const test = require('node:test');
const assert = require('node:assert/strict');
const {fork} = require('node:child_process');
const {once} = require('node:events');
const {mkdtemp, writeFile, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createSocket} = require('node:dgram');
const {generate, parse} = require('coap-packet');

test('settings server checks saved purifiers and ignores arbitrary hosts', {timeout:8000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'air-settings-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config = join(dir,'config.json');
  const devices = [{name:'Bedroom',protocol:'plain_coap',ip:'127.0.0.1'}];
  await writeFile(config, JSON.stringify({platforms:[{platform:'philipsAirNew',devices}]}));
  const socket = createSocket('udp4');
  socket.bind(5683,'127.0.0.1');
  await once(socket,'listening');
  t.after(()=>socket.close());
  const allowReply = Promise.withResolvers();
  socket.on('message',async (data,peer)=>{
    await allowReply.promise;
    const {token,messageId,code} = parse(data);
    assert.equal(code,'0.01');
    const reported = {modelid:'AC2729',pwr:'1',rh:44,pm25:7,secret:'hidden',swversion:{private:'hidden'},serial:'hidden'};
    socket.send(generate({token,messageId,ack:true,code:'2.05',
      payload:Buffer.from(JSON.stringify({state:{reported}}))}),peer.port,peer.address);
  });
  const child = fork(require.resolve('../homebridge-ui/server.js'),[],{
    env:{...process.env,HOMEBRIDGE_CONFIG_PATH:config,HOMEBRIDGE_STORAGE_PATH:dir},silent:true});
  t.after(()=>child.kill());
  assert.equal((await once(child,'message'))[0].action,'ready');
  async function request(path,body) {
    child.send({action:'request',requestId:'1',path,body});
    const [response] = await once(child,'message');
    assert.ok(response.payload.success);
    return response.payload.data;
  }
  assert.deepEqual(await request('/devices'),[{name:'Bedroom',protocol:'plain_coap'}]);
  assert.ok((await request('/check',{index:10})).error);
  const {Metrics} = require('../dist/metrics');
  const metrics = new Metrics(dir,devices[0].ip,assert.fail);
  metrics.record('failed');
  metrics.record('poll', 20);
  metrics.record('observe', 42);
  metrics.record('write');
  await metrics.flush();
  const [stats] = await request('/stats');
  assert.equal(stats.mode,'Live');
  assert.equal(stats.p95Ms,42);
  assert.equal(stats.reconnects,1);
  assert.equal(stats.updates,2);
  assert.equal(stats.writes,1);
  const sent = once(socket,'message');
  child.send({action:'request',requestId:'first',path:'/check',body:{index:0,ip:'invalid'}});
  await sent;
  assert.match((await request('/check',{index:0})).error,/in progress/);
  const completed = once(child,'message');
  allowReply.resolve();
  const [reply] = await completed;
  assert.equal(reply.payload.requestId,'first');
  const result = reply.payload.data;
  assert.equal(result.firmware,undefined);
  assert.equal(result.serial,undefined);
  assert.equal(result.model,'AC2729');
  assert.equal(result.humidity,44);
  assert.equal(result.secret,undefined);
  const {report} = await request('/report',{index:0});
  assert.match(report,/^modelid: "AC2729"$/m);
  assert.match(report,/^pm25: 7$/m);
  assert.doesNotMatch(report,/127\.0\.0\.1|Bedroom|: "?hidden"$/m);
  assert.ok((await request('/report',{index:5})).error);
});
