const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough,Writable}=require('node:stream');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {CodexAppServer,nativeCodexExecutable}=require('../app/src/main/codex-app-server.cjs');

test('Windows npm shims resolve to native binaries without invoking a shell',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'codex shim & fixture-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const shim=path.join(directory,'codex.cmd'),root=path.join(directory,'node_modules','@openai','codex'),platform=path.join(root,'node_modules','@openai','codex-win32-x64');
  const binary=path.join(platform,'vendor','x86_64-pc-windows-msvc','bin','codex.exe');
  fs.mkdirSync(path.dirname(binary),{recursive:true});fs.writeFileSync(path.join(platform,'package.json'),JSON.stringify({name:'@openai/codex-win32-x64',version:'1.0.0'}));fs.writeFileSync(binary,'fixture');
  assert.equal(nativeCodexExecutable(shim,{platform:'win32',arch:'x64'}),binary);
  assert.equal(nativeCodexExecutable('/usr/bin/codex',{platform:'linux'}),'/usr/bin/codex');
  fs.unlinkSync(binary);assert.throws(()=>nativeCodexExecutable(shim,{platform:'win32',arch:'x64'}),/네이티브/);
});

function fixture() {
  const child=new EventEmitter(),sent=[];child.pid=123456;
  child.stdout=new PassThrough();child.stderr=new PassThrough();
  child.stdin=new Writable({write(chunk,encoding,done){
    const message=JSON.parse(chunk.toString());sent.push(message);
    if(message.method==='initialize')queueMicrotask(()=>child.stdout.write(JSON.stringify({id:message.id,result:{userAgent:'fixture'}})+'\n'));
    done();
  },final(done){queueMicrotask(()=>child.emit('exit',0,null));done();}});
  const server=new CodexAppServer({executable:'fixture',spawnProcess:()=>child,terminate:async()=>child.emit('exit',0,null)});
  return {server,child,sent};
}

test('uncertain turn mutations retire the connection before late replies can revive work',async()=>{
  for(const method of ['turn/start','turn/steer','turn/interrupt']){
    const {server,child,sent}=fixture();await server.start();
    const failures=[];server.on('failure',error=>failures.push(error));
    await assert.rejects(server.request(method,{},2),error=>error.code==='REQUEST_TIMEOUT');
    assert.equal(server.ready,false);assert.equal(server.closed,true);
    assert.equal(failures.length,1);
    const request=sent.find(item=>item.method===method);
    child.stdout.write(JSON.stringify({id:request.id,result:{turn:{id:'late-turn'}}})+'\n');
    assert.equal(server.requests.pending.size,0);
    assert.throws(()=>server.send({method:'turn/start'}),/연결/);
    await server.close();
  }
});

test('read-only request timeouts do not retire a healthy provider connection',async()=>{
  const {server}=fixture();await server.start();
  await assert.rejects(server.request('account/read',{},2),error=>error.code==='REQUEST_TIMEOUT');
  assert.equal(server.ready,true);assert.equal(server.closed,false);await server.close();
});

test('handshake precedes use and responses can arrive out of order',async()=>{
  const {server,child,sent}=fixture();await server.start();
  assert.deepEqual(sent.slice(0,2).map(item=>item.method),['initialize','initialized']);
  const first=server.request('thread/start'),second=server.request('account/read');
  const [a,b]=sent.slice(-2);
  child.stdout.write(JSON.stringify({id:b.id,result:{account:null}})+'\n');
  child.stdout.write(JSON.stringify({id:a.id,result:{thread:{id:'thread-1'}}})+'\n');
  assert.deepEqual(await second,{account:null});assert.equal((await first).thread.id,'thread-1');
  await server.close();assert.equal(server.requests.pending.size,0);
});

test('split UTF-8 deltas and server requests are delivered without implicit approval',async()=>{
  const {server,child,sent}=fixture();await server.start();
  const events=[],requests=[];server.on('notification',event=>events.push(event));server.on('server-request',event=>requests.push(event));
  const bytes=Buffer.from(JSON.stringify({method:'item/agentMessage/delta',params:{delta:'함께 작업'}})+'\n');
  const start=bytes.indexOf(Buffer.from('함'));
  child.stdout.write(bytes.subarray(0,start+1));child.stdout.write(bytes.subarray(start+1));
  child.stdout.write(JSON.stringify({id:'approval-1',method:'item/commandExecution/requestApproval',params:{threadId:'thread-1'}})+'\n');
  assert.equal(events[0].params.delta,'함께 작업');assert.equal(requests.length,1);
  assert.equal(sent.some(item=>item.id==='approval-1'),false);
  server.respond('approval-1',{decision:'decline'});
  assert.deepEqual(sent.at(-1),{id:'approval-1',result:{decision:'decline'}});
  assert.throws(()=>server.respond('approval-1',{}),/만료/);
  await server.close();
});

test('provider exit rejects pending calls and startup cannot resurrect a closed connection',async()=>{
  const {server,child}=fixture();await server.start();
  const pending=server.request('turn/start');child.emit('exit',1,null);
  await assert.rejects(pending,/종료/);assert.equal(server.requests.pending.size,0);
  await server.close();await assert.rejects(server.request('thread/start'),/연결/);
});

test('malformed output fails pending work instead of silently dropping it',async()=>{
  const {server,child}=fixture();await server.start();
  const pending=server.request('thread/read');child.stdout.write('{bad json}\n');
  await assert.rejects(pending,/형식/);await server.close();
});
