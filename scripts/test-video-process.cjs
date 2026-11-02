const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {WorkspaceVideoProcess}=require('../app/src/main/workspace-video-process.cjs');

const id='12345678-1234-1234-1234-123456789abc';
const packet={jobId:id,action:'inspect',input:'C:\\fixture\\source.mp4'};
function fixture(){
  const owner=new EventEmitter();owner.isDestroyed=()=>false;
  const child=new EventEmitter();child.pid=123;child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kills=0;child.kill=()=>{child.kills++;return true;};
  const calls=[],processor=new WorkspaceVideoProcess({platform:'win32',spawnProcess:(...args)=>{calls.push(args);return child;}});
  return {owner,child,calls,processor};
}

test('video processor passes paths as JSON and returns validated metadata after child close',async()=>{
  const f=fixture(),pending=f.processor.run(f.owner,packet);
  const sent=JSON.parse(f.child.stdin.read().toString());assert.deepEqual(sent,{action:'inspect',input:packet.input});
  assert.equal(f.calls[0][2].windowsHide,true);assert.ok(f.calls[0][1].includes('Hidden'));assert.equal(f.calls[0][1].includes(packet.input),false);
  const result={ok:true,duration:12.5,width:960,height:540,bitrate:100000};f.child.stdout.write(JSON.stringify(result));f.child.emit('close',0);
  assert.deepEqual(await pending,result);assert.equal(f.processor.job,null);assert.equal(f.owner.listenerCount('destroyed'),0);await f.processor.close();
});

test('video cancellation stays busy until process close and rejects another owner cancellation',async()=>{
  const f=fixture(),pending=f.processor.run(f.owner,packet),rejected=assert.rejects(pending,/중단/);
  assert.deepEqual(f.processor.cancel({},id),{cancelRequested:false});assert.equal(f.child.kills,0);
  assert.deepEqual(f.processor.cancel(f.owner,id),{cancelRequested:true});assert.equal(f.child.kills,1);assert.ok(f.processor.job);
  await assert.rejects(f.processor.run(f.owner,packet),/이전 영상/);
  f.child.emit('close',0);await rejected;assert.equal(f.processor.job,null);await f.processor.close();
});

test('invalid video requests are rejected before spawning and failures do not expose helper details',async()=>{
  const f=fixture();
  for(const params of [{...packet,jobId:'bad'},{...packet,input:'relative.mp4'},{...packet,output:'C:\\output.mp4'},{...packet,action:'trim',output:packet.input,start:0,end:1,quality:'hd720p'},{...packet,action:'trim',output:'C:\\output.mp4',start:1,end:0,quality:'hd720p'}])await assert.rejects(f.processor.run(f.owner,params));
  assert.equal(f.calls.length,0);
  const pending=f.processor.run(f.owner,packet),rejected=assert.rejects(pending,error=>!error.message.includes(packet.input)&&/미디어 변환/.test(error.message));
  f.child.stdout.write(JSON.stringify({ok:false,error:packet.input}));f.child.emit('close',1);await rejected;await f.processor.close();
});

test('video helper output limits and shutdown wait for terminal process state',async()=>{
  const f=fixture(),pending=f.processor.run(f.owner,packet),rejected=assert.rejects(pending,/응답 한도/);
  f.child.stdout.write(Buffer.alloc(65537,97));assert.ok(f.processor.job);assert.equal(f.child.kills,1);
  const closing=f.processor.close();f.child.emit('close',1);await rejected;await closing;assert.equal(f.processor.job,null);
  await assert.rejects(f.processor.run(f.owner,packet),/사용할 수 없는/);
});
