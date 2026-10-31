const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const nativeFs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {WorkspaceRemoteUploads}=require('../app/src/main/workspace-remote-uploads.cjs');
const {registerRemoteUpload,removeRemoteUpload}=require('../app/src/main/workspace-remote-upload-catalog.cjs');
const {WorkspaceRemoteUploadBridge}=require('../app/src/main/workspace-remote-upload-bridge.cjs');

const sha=data=>crypto.createHash('sha256').update(data).digest('hex');
const grant=(data,extra={})=>({id:crypto.randomBytes(16).toString('hex'),state:'pending',name:'파일.txt',size:data.length,sha256:sha(data),expiresAt:Date.now()/1000+900,...extra});
async function* chunks(data){yield data.subarray(0,1);yield data.subarray(1);}
async function setup(t){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'empty-room-upload-test-')),root=path.join(directory,'uploads'),store=new WorkspaceRemoteUploads(root);
  t.after(async()=>{await store.close();await fs.rm(directory,{recursive:true,force:true});});
  return {directory,root,store};
}

test('upload bytes, immutable manifest and catalog commit use a generated storage path',async t=>{
  const {root,store}=await setup(t),data=Buffer.from([0,255,1,2,3]),prepared=grant(data);
  const attachment=await store.store(prepared,chunks(data),async record=>record);
  assert.equal(attachment.id,prepared.id);assert.equal(attachment.name,'파일.txt');assert.equal(path.dirname(attachment.path),await fs.realpath(root));
  assert.equal(path.basename(attachment.path),prepared.id+'.data.txt');assert.deepEqual(await fs.readFile(attachment.path),data);
  assert.equal(JSON.parse(await fs.readFile(path.join(root,prepared.id+'.json'),'utf8')).sha256,sha(data));
  await assert.rejects(fs.stat(path.join(root,prepared.id+'.part')),{code:'ENOENT'});
});

test('unknown commit keeps verified bytes and replay does not consume or overwrite a new body',async t=>{
  const {store}=await setup(t),data=Buffer.from('original'),prepared=grant(data),catalog=new Map();let attempts=0;
  const commit=async record=>{catalog.set(record.id,record);if(++attempts===1)throw new Error('response lost');return record;};
  await assert.rejects(store.store(prepared,chunks(data),commit),/response lost/);
  async function* neverRead(){throw new Error('duplicate body was read');}
  const restored=await store.store(prepared,neverRead(),commit);
  assert.deepEqual(await fs.readFile(restored.path),data);assert.equal(catalog.size,1);assert.equal(attempts,2);
  await assert.rejects(store.store({...prepared,name:'changed.txt'},chunks(data),commit));
  assert.deepEqual(await fs.readFile(restored.path),data);
});

test('invalid path names and size or hash failures do not reach catalog commit',async t=>{
  const {root,store}=await setup(t),data=Buffer.from('abc');let commits=0;const commit=async()=>{commits++;};
  for(const name of ['../escape','nested/file','nested\\file','.','..',''])await assert.rejects(store.store(grant(data,{name}),chunks(data),commit));
  await assert.rejects(store.store(grant(data,{size:67108865}),chunks(data),commit));
  const prepared=grant(data);
  await assert.rejects(store.store(prepared,chunks(Buffer.from('bad')),commit));
  assert.equal(commits,0);await assert.rejects(fs.stat(path.join(root,prepared.id+'.data.txt')),{code:'ENOENT'});
  let removed=0;await store.cleanup(prepared.id,async id=>{assert.equal(id,prepared.id);removed++;});
  assert.equal(removed,1);assert.deepEqual(await fs.readdir(root),[]);
});

test('catalog cleanup failure retains physical files and successful cleanup is idempotent',async t=>{
  const {root,store}=await setup(t),data=Buffer.from('content'),prepared=grant(data),record=await store.store(prepared,chunks(data),async item=>item);
  await assert.rejects(store.cleanup(prepared.id,async()=>{throw new Error('catalog unavailable');}),/catalog unavailable/);
  assert.deepEqual(await fs.readFile(record.path),data);
  await store.cleanup(prepared.id,async()=>{});await store.cleanup(prepared.id,async()=>{});
  assert.deepEqual(await fs.readdir(root),[]);
  await assert.rejects(store.cleanup('../outside',async()=>{}));
});

test('shutdown interrupts a stalled input iterator before any commit',async t=>{
  const {store}=await setup(t),prepared=grant(Buffer.from('a'));let waiting;const started=new Promise(resolve=>{waiting=resolve;});let commits=0;
  const stalled={
    [Symbol.asyncIterator](){return this;},
    next(){waiting();return new Promise(()=>{});},
    return(){return Promise.resolve({done:true});}
  };
  const operation=store.store(prepared,stalled,async()=>{commits++;});
  const rejected=assert.rejects(operation);await started;await store.close();await rejected;
  assert.equal(commits,0);await assert.rejects(store.store(prepared,chunks(Buffer.from('a')),async()=>{}));
});

test('unknown storage entries and symbolic-link targets are preserved and block cleanup',async t=>{
  const {root,store}=await setup(t),data=Buffer.from('data'),prepared=grant(data),record=await store.store(prepared,chunks(data),async item=>item);
  const foreign=path.join(root,'not-an-upload.txt');await fs.writeFile(foreign,'keep');
  await assert.rejects(store.cleanup(prepared.id,async()=>{}));assert.equal(await fs.readFile(foreign,'utf8'),'keep');
  assert.deepEqual(await fs.readFile(record.path),data);await fs.unlink(foreign);
  const link=path.join(root,prepared.id+'.part');
  try{await fs.symlink(record.path,link,'file');}catch(error){if(['EPERM','ENOTSUP','EACCES'].includes(error.code)){t.skip('This environment does not permit creating a file symlink.');return;}throw error;}
  await assert.rejects(store.cleanup(prepared.id,async()=>{}));assert.deepEqual(await fs.readFile(record.path),data);
});

test('catalog registration and cleanup preserve unrelated attachments across reload and retry',async t=>{
  const {directory,root,store}=await setup(t),data=Buffer.from('content'),prepared=grant(data),catalog=path.join(directory,'catalog.json');
  const other={id:'local-file',path:path.join(directory,'keep.bin'),name:'keep.bin',kind:'file',size:4};await fs.writeFile(other.path,'keep');
  const attachments={catalog,items:new Map([[other.id,other]])};await fs.writeFile(catalog,JSON.stringify([other]));
  const record=await store.store(prepared,chunks(data),async item=>registerRemoteUpload(attachments,item,store.canonical));
  assert.equal(attachments.items.size,2);assert.deepEqual(attachments.items.get(other.id),other);
  attachments.items=new Map(JSON.parse(await fs.readFile(catalog,'utf8')).map(item=>[item.id,Object.fromEntries(Object.entries(item).reverse())]));
  registerRemoteUpload(attachments,record,store.canonical);assert.equal(attachments.items.size,2);
  await store.cleanup(prepared.id,async(id,canonical)=>removeRemoteUpload(attachments,id,canonical));
  assert.equal(attachments.items.size,1);assert.equal(await fs.readFile(other.path,'utf8'),'keep');assert.deepEqual(await fs.readdir(root),[]);
  assert.equal(JSON.parse(await fs.readFile(catalog,'utf8')).length,1);
});

test('failed catalog persistence does not publish a new in-memory attachment or erase stored bytes',async t=>{
  const {directory,store}=await setup(t),data=Buffer.from('content'),prepared=grant(data),catalog=path.join(directory,'catalog.json');
  await fs.writeFile(catalog,'[]');const attachments={catalog,items:new Map()};
  await assert.rejects(store.store(prepared,chunks(data),async item=>{
    const rename=nativeFs.renameSync;nativeFs.renameSync=()=>{throw new Error('catalog rename failed');};
    try{return registerRemoteUpload(attachments,item,store.canonical);}finally{nativeFs.renameSync=rename;}
  }),/catalog rename failed/);
  assert.equal(attachments.items.size,0);
  assert.deepEqual(JSON.parse(await fs.readFile(catalog,'utf8')),[]);assert.deepEqual((await fs.readdir(directory)).sort(),['catalog.json','uploads']);
  const payload=path.join(store.canonical,prepared.id+'.data.txt');assert.deepEqual(await fs.readFile(payload),data);
  const record=await store.store(prepared,chunks(data),async item=>registerRemoteUpload(attachments,item,store.canonical));
  const foreign=path.join(directory,'foreign.bin');await fs.writeFile(foreign,'keep');attachments.items.set(prepared.id,{...record,path:foreign});
  await assert.rejects(store.cleanup(prepared.id,async(id,canonical)=>removeRemoteUpload(attachments,id,canonical)));
  assert.equal(await fs.readFile(foreign,'utf8'),'keep');assert.deepEqual(await fs.readFile(payload),data);
});

test('bridge rechecks permission after receiving bytes before registering the native catalog',async t=>{
  const {directory,store}=await setup(t),data=Buffer.from('content'),prepared=grant(data),attachments={catalog:path.join(directory,'catalog.json'),items:new Map()};let prepares=0,finishes=0;
  const backend={async request(_method,packet){if(packet.action==='upload.prepare')return ++prepares===1?{ok:true,result:prepared}:{ok:false,status:403};finishes++;throw new Error('must not finish');}};
  const bridge=new WorkspaceRemoteUploadBridge({backend,store,attachments});
  await assert.rejects(bridge.receive('test-only-token',{shareId:'share',operationId:'operation'},chunks(data)));
  assert.equal(prepares,2);assert.equal(finishes,0);assert.equal(attachments.items.size,0);
  await assert.rejects(fs.access(attachments.catalog));
});

test('bridge recovers a lost backend commit response through the original ready receipt',async t=>{
  const {directory,store}=await setup(t),data=Buffer.from('content'),prepared=grant(data),attachments={catalog:path.join(directory,'catalog.json'),items:new Map()};
  let ready=false,commits=0;
  const backend={async request(method,packet){
    assert.equal(method,'workspace.runtime.team.remote');
    if(packet.action==='upload.prepare')return {ok:true,result:ready?{...prepared,state:'ready',artifactId:'team-upload:'+prepared.id}:prepared};
    assert.equal(packet.action,'upload.finish');assert.equal(packet.params.attachment.id,prepared.id);commits++;ready=true;throw new Error('response lost');
  }};
  const bridge=new WorkspaceRemoteUploadBridge({backend,store,attachments}),params={shareId:'share',operationId:'operation'};
  await assert.rejects(bridge.receive('test-only-token',params,chunks(data)),/response lost/);
  async function* neverRead(){throw new Error('duplicate body was consumed');}
  const result=await bridge.receive('test-only-token',params,neverRead());
  assert.equal(result.state,'ready');assert.equal(result.artifactId,'team-upload:'+prepared.id);assert.equal(commits,1);assert.equal(attachments.items.size,1);
});

test('bridge reports uncertain cleanup without claiming released quota, then retries safely',async t=>{
  const {directory,root,store}=await setup(t),data=Buffer.from('content'),prepared=grant(data),attachments={catalog:path.join(directory,'catalog.json'),items:new Map()};
  await store.store(prepared,chunks(data),async item=>registerRemoteUpload(attachments,item,store.canonical));
  let completed=0;
  const backend={async request(method,params){
    assert.equal(method,'workspace.runtime.team.upload.maintenance');
    if(params.action==='claim')return [{id:prepared.id,cleanupToken:'lease'}];
    if(params.action==='check')return {id:prepared.id,state:'cleaning'};
    assert.equal(params.action,'complete');if(++completed===1)throw new Error('response lost');return {id:prepared.id,state:'canceled'};
  }};
  const bridge=new WorkspaceRemoteUploadBridge({backend,store,attachments});
  assert.deepEqual(await bridge.maintain(),{cleaned:0,failed:1});assert.ok(bridge.lastMaintenanceError);
  assert.equal(attachments.items.size,0);assert.deepEqual(await fs.readdir(root),[]);
  assert.deepEqual(await bridge.maintain(),{cleaned:1,failed:0});assert.equal(bridge.lastMaintenanceError,null);
});
