const test=require('node:test');
const assert=require('node:assert/strict');
const {WorkspaceVault}=require('../app/src/main/workspace-vault.cjs');

function fixture(){
  const vault=Object.create(WorkspaceVault.prototype),calls=[];vault.file='/unused-vault-file';vault.mutate=async(_file,action)=>action();vault.useValueLocked=(...args)=>{calls.push(args);return 'test-only-placeholder';};
  const use=(scope,authority)=>vault.useValue('item',1,'https://example.test','value','workspace:chat:agent','agent',scope,authority);
  return {vault,calls,use};
}

test('authority failure or a stale post-check guard never reaches decryption or one-use consumption',async()=>{
  for(const authority of [async()=>{throw new Error('revoked');},async()=>()=>false]){
    const f=fixture();let scopeReads=0;await assert.rejects(f.use(()=>{scopeReads++;return {};},authority));assert.equal(f.calls.length,0);assert.equal(scopeReads,0);
  }
});

test('scope is reread synchronously inside the mutation after the authority check',async()=>{
  const f=fixture(),order=[];let turnId='old-turn';
  const value=await f.use(()=>{order.push('scope');return {turnId,messageScope:'message'};},async()=>{order.push('authority');turnId='current-turn';return ()=>{order.push('guard');return true;};});
  assert.deepEqual(order,['authority','guard','scope']);assert.equal(value,'test-only-placeholder');assert.equal(f.calls.length,1);assert.deepEqual(f.calls[0].slice(-2),['current-turn','message']);
});

test('team policy defaults to no grants and rejects viewers, duplicate grants and malformed IDs',()=>{
  const vault=Object.create(WorkspaceVault.prototype);vault.available=()=>true;vault.read=()=>[{id:'item',label:'항목',kind:'secret',updatedAt:1,revision:1}];assert.deepEqual(vault.list().items[0].allowedTeams,[]);
  for(const policy of [null,[{teamId:'bad',roles:['member']}],[{teamId:'a'.repeat(32),roles:['viewer']}],[{teamId:'a'.repeat(32),roles:['admin','admin']}],[{teamId:'a'.repeat(32),roles:['member']},{teamId:'a'.repeat(32),roles:['admin']}]])assert.throws(()=>vault.teamPolicy(policy));
  assert.deepEqual(vault.teamPolicy([{teamId:'b'.repeat(32),roles:['member','admin']},{teamId:'a'.repeat(32),roles:['admin']}]),[{teamId:'a'.repeat(32),roles:['admin']},{teamId:'b'.repeat(32),roles:['admin','member']}]);
});

test('scope-only changes preserve ciphertext and version the team policy',()=>{
  const vault=Object.create(WorkspaceVault.prototype);let items=[{id:'item',label:'항목',kind:'secret',encrypted:'test-only-ciphertext',updatedAt:1,revision:1,allowedOrigins:[],allowedTargets:[]}];
  vault.read=()=>structuredClone(items);vault.write=value=>{items=structuredClone(value);};
  const policy=[{teamId:'a'.repeat(32),roles:['member']}];vault.scopeLocked({id:'item',expectedRevision:1,allowedOrigins:[],allowedTargets:[],allowedTeams:policy});assert.equal(items[0].encrypted,'test-only-ciphertext');assert.equal(items[0].revision,2);assert.deepEqual(items[0].allowedTeams,policy);
  assert.throws(()=>vault.scopeLocked({id:'item',expectedRevision:1,allowedOrigins:[],allowedTargets:[],allowedTeams:[]}));assert.deepEqual(items[0].allowedTeams,policy);
  vault.scopeLocked({id:'item',expectedRevision:2,allowedOrigins:[],allowedTargets:[],allowedTeams:[]});assert.deepEqual(items[0].allowedTeams,[]);assert.equal(items[0].revision,3);
});

test('exhausted revisions reject replacement, scope changes and single-use input before mutation or crypto',()=>{
  const vault=Object.create(WorkspaceVault.prototype),target={runId:'run',workerId:'worker',turnId:'a'.repeat(64),expiresAt:Date.now()+60000,singleUse:true};
  const item={id:'item',label:'항목',kind:'secret',encrypted:'placeholder',revision:Number.MAX_SAFE_INTEGER,allowedOrigins:['https://example.test'],allowedTargets:[target]};
  let writes=0,cryptoCalls=0;vault.available=()=>true;vault.read=()=>[item];vault.write=()=>{writes++;};vault.storage={encryptString(){cryptoCalls++;throw new Error('unexpected encrypt');},decryptString(){cryptoCalls++;throw new Error('unexpected decrypt');}};
  assert.throws(()=>vault.saveLocked({id:'item',expectedRevision:item.revision,label:'항목',kind:'secret',value:'placeholder'}),/버전 한도/);
  assert.throws(()=>vault.scopeLocked({id:'item',expectedRevision:item.revision,allowedOrigins:[],allowedTargets:[]}),/버전 한도/);
  assert.throws(()=>vault.useValueLocked('item',item.revision,'https://example.test','value','run','worker',target.turnId),/버전 한도/);
  assert.equal(writes,0);assert.equal(cryptoCalls,0);assert.deepEqual(item.allowedTargets,[target]);assert.deepEqual(item.allowedOrigins,['https://example.test']);assert.equal(item.revision,Number.MAX_SAFE_INTEGER);
});

test('the final safe revision remains readable and does not wrap to a reusable version',()=>{
  const vault=Object.create(WorkspaceVault.prototype);let stored={id:'item',revision:Number.MAX_SAFE_INTEGER-1,allowedOrigins:[],allowedTargets:[],encrypted:'placeholder'};
  vault.read=()=>[structuredClone(stored)];vault.write=items=>{stored=structuredClone(items[0]);};
  vault.scopeLocked({id:'item',expectedRevision:stored.revision,allowedOrigins:[],allowedTargets:[]});assert.equal(stored.revision,Number.MAX_SAFE_INTEGER);assert.equal(Number.isSafeInteger(stored.revision),true);
  assert.throws(()=>vault.scopeLocked({id:'item',expectedRevision:stored.revision,allowedOrigins:[],allowedTargets:[]}),/버전 한도/);assert.equal(stored.revision,Number.MAX_SAFE_INTEGER);
});
