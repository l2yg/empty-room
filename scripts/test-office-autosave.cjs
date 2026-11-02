const test=require('node:test');
const assert=require('node:assert/strict');
const OfficeAutosave=require('../app/src/renderer/workspace-office-autosave.js');

function timers(){let index=0;const pending=new Map();return {pending,schedule:callback=>{pending.set(++index,callback);return index;},cancel:id=>pending.delete(id)};}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('DOCX autosave coalesces input and writes the latest immutable snapshot',async()=>{
  const clock=timers(),sent=[];let text='first',version=0,request=0;
  const queue=new OfficeAutosave({...clock,requestId:()=>String(++request),snapshot:()=>({text,expectedRevision:version}),save:async packet=>{sent.push(packet);packet.text='transport mutation';return {draftRevision:1};},onSaved:(result,packet)=>{version=result.draftRevision;assert.equal(packet.text,'latest');}});
  queue.request();text='latest';queue.request();assert.equal(clock.pending.size,1);
  await queue.flush();assert.equal(sent.length,1);assert.equal(version,1);assert.equal(queue.busy,false);assert.equal(clock.pending.size,0);assert.equal(queue.close(),true);
});

test('typing during an in-flight save queues the next version without parallel writes',async()=>{
  const clock=timers(),sent=[];let text='first',version=0,release;
  const queue=new OfficeAutosave({...clock,requestId:()=>String(sent.length+1),snapshot:()=>({text,expectedRevision:version}),save:packet=>{sent.push(packet);return new Promise(resolve=>{release=resolve;});},onSaved:result=>{version=result.draftRevision;}});
  queue.request();const first=queue.flush();await settle();assert.equal(queue.busy,true);
  text='second';queue.request();assert.equal(queue.flush(),first);assert.equal(sent.length,1);assert.equal(queue.close(),false);
  release({draftRevision:1});await first;const second=queue.flush();await settle();
  assert.deepEqual(sent.map(packet=>[packet.text,packet.expectedRevision]),[['first',0],['second',1]]);
  release({draftRevision:2});await second;assert.equal(queue.close(),true);
});

test('ambiguous save replays the exact packet before saving newer input',async()=>{
  const clock=timers(),sent=[],receipts=new Map();let text='first',version=0,request=0,last=null;
  const queue=new OfficeAutosave({...clock,requestId:()=>String(++request),snapshot:()=>text===last?null:{text,expectedRevision:version},save:async packet=>{
    sent.push(structuredClone(packet));if(receipts.has(packet.requestId))return receipts.get(packet.requestId);
    const result={draftRevision:packet.expectedRevision+1};receipts.set(packet.requestId,result);if(sent.length===1)throw new Error('response lost');return result;
  },onSaved:(result,packet)=>{version=result.draftRevision;last=packet.text;}});
  queue.request();assert.equal(await queue.flush(),false);assert.equal(queue.failed,true);assert.equal(clock.pending.size,0);
  text='newer';queue.request();assert.equal(sent.length,1);assert.equal(await queue.retry(),true);
  assert.deepEqual(sent[0],sent[1]);assert.equal(version,1);
  await queue.flush();assert.equal(sent[2].text,'newer');assert.equal(sent[2].expectedRevision,1);assert.notEqual(sent[2].requestId,sent[0].requestId);
  queue.close();
});

test('conflicts stop automatic writes and explicit reset preserves control of recovery',async()=>{
  const clock=timers();let calls=0,errors=0;
  const queue=new OfficeAutosave({...clock,requestId:()=> 'conflict-request',snapshot:()=>({text:'local',expectedRevision:0}),save:async()=>{calls++;throw new Error('draft conflict');},onError:()=>{errors++;}});
  queue.request();await queue.flush();queue.request();queue.kick();assert.equal(clock.pending.size,0);assert.equal(calls,1);assert.equal(errors,1);
  assert.equal(await queue.flush(true),false);assert.equal(calls,1);queue.reset();assert.equal(queue.failed,false);assert.equal(queue.packet,null);queue.close();
});

test('manual operations defer queued autosaves and normal close can flush after locking inputs',async()=>{
  const clock=timers(),sent=[];let enabled=false;
  const queue=new OfficeAutosave({...clock,requestId:()=> 'close-request',enabled:()=>enabled,snapshot:()=>({text:'latest',expectedRevision:0}),save:async packet=>{sent.push(packet);return {draftRevision:1};}});
  queue.request();assert.equal(clock.pending.size,0);assert.equal(await queue.flush(),false);assert.equal(sent.length,0);
  enabled=true;queue.kick();assert.equal(clock.pending.size,1);enabled=false;
  assert.equal(await queue.flush(true),true);assert.equal(sent.length,1);assert.equal(queue.close(),true);assert.equal(clock.pending.size,0);
  queue.request();assert.equal(clock.pending.size,0);
});

test('normal close drains an in-flight write and the latest queued input while manual controls are locked',async()=>{
  const clock=timers(),sent=[];let text='first',version=0,release,enabled=true;
  const queue=new OfficeAutosave({...clock,requestId:()=>String(sent.length+1),enabled:()=>enabled,snapshot:()=>({text,expectedRevision:version}),save:packet=>{sent.push(packet);return new Promise(resolve=>{release=resolve;});},onSaved:result=>{version=result.draftRevision;}});
  queue.request();const first=queue.flush();await settle();text='latest';queue.request();enabled=false;
  const draining=queue.drain();release({draftRevision:1});await first;await settle();
  assert.equal(sent.length,2);assert.equal(sent[1].text,'latest');assert.equal(sent[1].expectedRevision,1);assert.equal(queue.busy,true);
  release({draftRevision:2});assert.equal(await draining,true);assert.equal(queue.close(),true);assert.equal(clock.pending.size,0);
});

test('invalid save acknowledgements never mark data as stored and retain the exact retry packet',async()=>{
  for(const acknowledgement of [undefined,null,{}, {draftRevision:0},{draftRevision:2},{draftRevision:'1'},{draftRevision:NaN}]){
    const clock=timers(),sent=[];let saved=0,reply=acknowledgement;
    const queue=new OfficeAutosave({...clock,requestId:()=> 'same-request',snapshot:()=>({text:'local',expectedRevision:0}),save:async packet=>{sent.push(packet);return reply;},onSaved:()=>{saved++;}});
    queue.request();assert.equal(await queue.flush(),false);assert.equal(queue.failed,true);assert.equal(saved,0);assert.equal(await queue.drain(),false);
    reply={draftRevision:1};assert.equal(await queue.retry(),true);assert.deepEqual(sent[0],sent[1]);assert.equal(saved,1);queue.close();
  }
});

test('invalid expected versions or snapshot construction failures stop before any write',async()=>{
  for(const expectedRevision of [undefined,null,-1,1.5,Number.MAX_SAFE_INTEGER]){
    let writes=0,errors=0;const clock=timers(),queue=new OfficeAutosave({...clock,requestId:()=> 'invalid',snapshot:()=>({expectedRevision}),save:async()=>{writes++;},onError:()=>{errors++;}});
    queue.request();assert.equal(await queue.flush(),false);assert.equal(writes,0);assert.equal(errors,1);queue.close();
  }
  const clock=timers();let errors=0;
  const queue=new OfficeAutosave({...clock,snapshot:()=>({expectedRevision:0}),requestId:()=>{throw new Error('request id unavailable');},save:async()=>{throw new Error('must not run');},onError:()=>{errors++;}});
  queue.request();assert.equal(await queue.flush(),false);assert.equal(queue.failed,true);assert.equal(errors,1);queue.close();
});
