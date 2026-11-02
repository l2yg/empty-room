const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {WorkspaceVideoEdits}=require('../app/src/main/workspace-video-edits.cjs');

const mp4=()=>{const bytes=Buffer.alloc(32);bytes.writeUInt32BE(32);bytes.write('ftypisom',4);return bytes;};
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'empty-room-video-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source=path.join(root,'source.mp4'),destination=path.join(root,'copy.mp4');await fs.writeFile(source,mp4());
  const owner=new EventEmitter();owner.isDestroyed=()=>false;
  const calls=[],processor={platform:'win32',cancel:()=>({cancelRequested:false}),close:async()=>{},run:async(owner,params)=>{
    calls.push(params);
    if(params.action==='inspect')return {ok:true,duration:params.input===source?10:2,width:1280,height:720,bitrate:1000};
    await fs.writeFile(params.output,mp4());return {ok:true,duration:params.end-params.start,quality:params.quality};
  }};
  const edits=new WorkspaceVideoEdits({processor});t.after(()=>edits.close());
  const services={attachments:{get:id=>{assert.equal(id,'source');return {path:source,name:'source.mp4'};}},showSaveDialog:async()=>({filePath:destination})};
  const inspect=()=>edits.run(owner,{id:'source',jobId:crypto.randomUUID(),action:'inspect'},services);
  const trim=revision=>({id:'source',jobId:crypto.randomUUID(),action:'trim',revision,start:1,end:3,quality:'hd720p'});
  return {root,source,destination,owner,calls,processor,edits,services,inspect,trim};
}

test('registered video inspection and export preserve source and replay the same request without another write',async t=>{
  const f=await fixture(t),info=await f.inspect(),params=f.trim(info.revision);
  assert.match(info.revision,/^[a-f0-9]{64}$/);assert.equal(info.path,undefined);
  const result=await f.edits.run(f.owner,params,f.services);
  assert.deepEqual(result,{saved:true,start:1,end:3,quality:'hd720p',cleanupPending:false});
  assert.equal(Object.getOwnPropertyDescriptor(result,'cleanupPending').get,undefined);
  assert.equal(f.calls.at(-1).action,'inspect');assert.notEqual(f.calls.at(-1).input,f.source);
  assert.deepEqual(await fs.readFile(f.destination),mp4());assert.deepEqual(await fs.readFile(f.source),mp4());
  const count=f.calls.length;assert.deepEqual(await f.edits.run(f.owner,params,f.services),result);assert.equal(f.calls.length,count);
  result.saved=false;assert.equal((await f.edits.run(f.owner,params,f.services)).saved,true);
  await assert.rejects(f.edits.run(f.owner,{...params,end:4},f.services),/완료한 영상/);
  assert.deepEqual((await fs.readdir(f.root)).sort(),['copy.mp4','source.mp4']);
});

test('stale revisions and raw renderer paths cannot start a video export',async t=>{
  const f=await fixture(t),info=await f.inspect(),params=f.trim(info.revision),before=f.calls.length;
  await assert.rejects(f.edits.run(f.owner,{...params,input:f.source},f.services),/요청 식별자/);
  await fs.appendFile(f.source,'changed');
  await assert.rejects(f.edits.run(f.owner,params,f.services),/원본이 변경/);
  assert.equal(f.calls.length,before);assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
  const fresh=await f.inspect();assert.notEqual(fresh.revision,info.revision);
  assert.equal((await f.edits.run(f.owner,f.trim(fresh.revision),f.services)).saved,true);
});

test('a changed source during conversion prevents installing a copy and removes the staging file',async t=>{
  const f=await fixture(t),info=await f.inspect(),run=f.processor.run;
  f.processor.run=async(owner,params)=>{const result=await run(owner,params);if(params.action==='trim')await fs.appendFile(f.source,'changed');return result;};
  await assert.rejects(f.edits.run(f.owner,f.trim(info.revision),f.services),/원본 영상이 변경/);
  assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
});

test('a changed destination is preserved instead of being overwritten',async t=>{
  const f=await fixture(t),info=await f.inspect(),run=f.processor.run;await fs.writeFile(f.destination,'old');
  f.processor.run=async(owner,params)=>{const result=await run(owner,params);if(params.action==='trim')await fs.writeFile(f.destination,'new destination');return result;};
  await assert.rejects(f.edits.run(f.owner,f.trim(info.revision),f.services),/대상 파일이 변경/);
  assert.equal(await fs.readFile(f.destination,'utf8'),'new destination');
  assert.equal((await fs.readdir(f.root)).some(name=>name.startsWith('.room-video-')),false);
});

test('owner-bound cancellation waits for converter termination before removing staging',async t=>{
  const f=await fixture(t),info=await f.inspect(),params=f.trim(info.revision),run=f.processor.run;
  let entered,finish,temporary;const started=new Promise(resolve=>{entered=resolve;});
  f.processor.run=(owner,packet)=>{if(packet.action!=='trim')return run(owner,packet);temporary=packet.output;entered();return new Promise(resolve=>{finish=resolve;});};
  let cancelled=0;f.processor.cancel=()=>{cancelled++;return {cancelRequested:true};};
  const pending=f.edits.run(f.owner,params,f.services),rejected=assert.rejects(pending,/취소/);await started;
  assert.deepEqual(f.edits.cancel({},params.jobId),{cancelRequested:false});assert.equal(cancelled,0);
  assert.deepEqual(f.edits.cancel(f.owner,params.jobId),{cancelRequested:true});assert.equal(cancelled,1);
  await fs.stat(temporary);assert.ok(f.edits.job);
  await assert.rejects(f.edits.run(f.owner,{...params,jobId:crypto.randomUUID()},f.services),/이전 영상/);
  finish({ok:true});await rejected;assert.equal(f.edits.job,null);
  assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
});

test('save dialog cancellation does not create a staging file',async t=>{
  const f=await fixture(t),info=await f.inspect();f.services.showSaveDialog=async()=>({canceled:true});
  assert.deepEqual(await f.edits.run(f.owner,f.trim(info.revision),f.services),{saved:false});
  assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
});

test('a conversion with an unreadable or wrong-duration output never installs a copy',async t=>{
  for(const duration of [NaN,0,.5,5]){
    const f=await fixture(t),info=await f.inspect(),run=f.processor.run;
    f.processor.run=(owner,params)=>params.action==='inspect'&&params.input!==f.source?Promise.resolve({ok:true,duration}):run(owner,params);
    await assert.rejects(f.edits.run(f.owner,f.trim(info.revision),f.services),/재생 길이/);
    assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
  }
  const f=await fixture(t),info=await f.inspect(),run=f.processor.run;
  f.processor.run=(owner,params)=>{if(params.action==='inspect'&&params.input!==f.source)throw new Error('사본을 다시 읽지 못했습니다.');return run(owner,params);};
  await assert.rejects(f.edits.run(f.owner,f.trim(info.revision),f.services),/다시 읽지 못/);
  assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
});

test('output mutation during readback cannot pass the final file identity check',async t=>{
  const f=await fixture(t),info=await f.inspect(),run=f.processor.run;
  f.processor.run=async(owner,params)=>{const result=await run(owner,params);if(params.action==='inspect'&&params.input!==f.source)await fs.appendFile(params.input,'changed');return result;};
  await assert.rejects(f.edits.run(f.owner,f.trim(info.revision),f.services),/사본이 확인 중 변경/);
  assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
});

test('source mutation during output readback prevents final installation',async t=>{
  const f=await fixture(t),info=await f.inspect(),run=f.processor.run;
  f.processor.run=async(owner,params)=>{const result=await run(owner,params);if(params.action==='inspect'&&params.input!==f.source)await fs.appendFile(f.source,'changed during readback');return result;};
  await assert.rejects(f.edits.run(f.owner,f.trim(info.revision),f.services),/원본 영상이 변경/);
  assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
});

test('filesystem failures do not disclose native paths in the error or its receipt',async t=>{
  const f=await fixture(t),params={id:'source',jobId:crypto.randomUUID(),action:'inspect'};await fs.unlink(f.source);
  for(let index=0;index<2;index++)await assert.rejects(f.edits.run(f.owner,params,f.services),error=>/접근 권한/.test(error.message)&&!error.message.includes(f.source));
});

test('cancelling output readback keeps the temporary file until the reader finishes',async t=>{
  const f=await fixture(t),info=await f.inspect(),params=f.trim(info.revision),run=f.processor.run;
  let entered,finish,temporary;const started=new Promise(resolve=>{entered=resolve;});
  f.processor.run=(owner,packet)=>{if(packet.action!=='inspect'||packet.input===f.source)return run(owner,packet);temporary=packet.input;entered();return new Promise(resolve=>{finish=resolve;});};
  const pending=f.edits.run(f.owner,params,f.services),rejected=assert.rejects(pending,/취소/);await started;
  f.edits.cancel(f.owner,params.jobId);await fs.stat(temporary);assert.ok(f.edits.job);
  finish({ok:true,duration:2});await rejected;
  assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
});

test('invalid MP4 headers cannot be accepted by a successful converter response',async t=>{
  const f=await fixture(t),info=await f.inspect(),run=f.processor.run;
  f.processor.run=async(owner,params)=>{const result=await run(owner,params);if(params.action==='trim')await fs.writeFile(params.output,Buffer.alloc(32));return result;};
  await assert.rejects(f.edits.run(f.owner,f.trim(info.revision),f.services),/MP4 헤더/);
  assert.deepEqual(await fs.readdir(f.root),['source.mp4']);
});
