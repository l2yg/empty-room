const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {WorkspaceVaultAuditOutbox}=require('../app/src/main/workspace-vault-audit-outbox.cjs');
const packet=phase=>({conversationId:'chat',agentId:'agent',operationId:'a'.repeat(32),sources:[{sourceMessageId:'source',rootId:'root'}],phase});
function fixture(initial=[]){
  const outbox=Object.create(WorkspaceVaultAuditOutbox.prototype);let stored=structuredClone(initial);outbox.read=()=>structuredClone(stored);outbox.write=items=>{stored=structuredClone(items);};outbox.exclusive=async action=>action();
  return {outbox,stored:()=>stored};
}
test('recovery reports only terminal audit metadata and never repeats approval or browser input',async()=>{
  for(const [local,remote,expected] of [['pending','pending','failed'],['approved','approved','unknown'],['inserted','approved','inserted'],['failed','approved','failed'],['approved','pending','failed']]){
    const f=fixture([packet(local)]),calls=[];const backend={async request(method,params){calls.push({method,params});return method.endsWith('.receipt')?{tracked:true,phase:remote}:{tracked:true,phase:params.phase};}};
    assert.deepEqual(await f.outbox.recover(backend),{recovered:1});assert.equal(calls.length,2);assert.equal(calls[1].params.phase,expected);assert.equal(calls[0].params.phase,undefined);assert.equal(calls[1].method,'workspace.runtime.team.vault.audit');assert.deepEqual(f.stored(),[]);
  }
});
test('committed terminal receipt resolves a stale local result without another write',async()=>{
  const f=fixture([packet('approved')]);let calls=0;await f.outbox.recover({async request(method){calls++;assert.match(method,/\.receipt$/);return {tracked:true,phase:'inserted'};}});assert.equal(calls,1);assert.deepEqual(f.stored(),[]);
});
test('uncertain response and missing approved receipt preserve recovery metadata',async()=>{
  for(const receipt of [null,{tracked:false},{tracked:true,phase:'bad'}]){const f=fixture([packet('approved')]);await assert.rejects(f.outbox.recover({async request(){return receipt;}}));assert.equal(f.stored().length,1);}
  const f=fixture([packet('inserted')]);await assert.rejects(f.outbox.recover({async request(method){if(method.endsWith('.receipt'))return {tracked:true,phase:'approved'};throw new Error('lost final response');}}));assert.equal(f.stored()[0].phase,'inserted');
});
test('outbox rejects secret fields, changed scope and changes to a staged terminal outcome',async()=>{
  const f=fixture();assert.throws(()=>f.outbox.validate({...packet('pending'),value:'never-store'}));
  await f.outbox.attempt(async session=>{session.stage(packet('pending'));assert.throws(()=>session.stage({...packet('approved'),agentId:'other'}));session.stage(packet('approved'));session.stage(packet('inserted'));assert.throws(()=>session.stage(packet('unknown')));session.complete(packet('inserted').operationId);});assert.deepEqual(f.stored(),[]);
});

test('operator summary exposes only counts and lock recovery rejects arbitrary paths or fingerprints',async()=>{
  const f=fixture([packet('approved')]);assert.deepEqual(await f.outbox.summary(),{pending:1,limit:128});
  for(const target of ['items','../vault','team-audit/other',undefined]){assert.throws(()=>f.outbox.lockRecovery(target));assert.throws(()=>f.outbox.recoverLock(target,'a'.repeat(64)));}
  for(const fingerprint of [null,'','../file','g'.repeat(64)])assert.throws(()=>f.outbox.recoverLock('team-audit',fingerprint));
  assert.equal(f.stored()[0].phase,'approved');
});

test('failed stage persistence cannot advance the in-memory phase or permit a terminal transition',async()=>{
  const f=fixture();const write=f.outbox.write.bind(f.outbox);let fail=true;
  f.outbox.write=items=>{if(fail&&items.some(item=>item.phase==='approved'))throw new Error('disk unavailable');write(items);};
  await f.outbox.attempt(async session=>{session.stage(packet('pending'));assert.throws(()=>session.stage(packet('approved')),/disk unavailable/);assert.throws(()=>session.stage(packet('inserted')),/종료 단계/);assert.equal(f.stored()[0].phase,'pending');fail=false;session.stage(packet('approved'));session.stage(packet('inserted'));});
  assert.equal(f.stored()[0].phase,'inserted');
});

test('filesystem persistence round trips metadata and rejects corrupt, oversized or duplicate records',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'vault-audit-outbox-'));
  try{
    const outbox=new WorkspaceVaultAuditOutbox({getPath:()=>directory});assert.deepEqual(outbox.read(),[]);
    outbox.write([packet('pending')]);assert.deepEqual(outbox.read(),[packet('pending')]);assert.deepEqual(fs.readdirSync(directory),['vault-team-audit-outbox.json']);
    fs.writeFileSync(outbox.file,'{');assert.throws(()=>outbox.read());
    fs.writeFileSync(outbox.file,JSON.stringify([packet('pending'),packet('approved')]));assert.throws(()=>outbox.read(),/중복/);
    fs.writeFileSync(outbox.file,JSON.stringify([{...packet('pending'),value:'forbidden'}]));assert.throws(()=>outbox.read(),/형식/);
    fs.writeFileSync(outbox.file,' '.repeat(8*1024*1024+1));assert.throws(()=>outbox.read(),/한도/);
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('failed rename preserves the prior file and removes the temporary file',context=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'vault-audit-outbox-'));
  try{
    const outbox=new WorkspaceVaultAuditOutbox({getPath:()=>directory});outbox.write([packet('pending')]);
    const rename=context.mock.method(fs,'renameSync',()=>{throw new Error('rename denied');});
    try{assert.throws(()=>outbox.write([packet('approved')]),/rename denied/);assert.deepEqual(outbox.read(),[packet('pending')]);assert.deepEqual(fs.readdirSync(directory),['vault-team-audit-outbox.json']);}finally{rename.mock.restore();}
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
