const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const syncFs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {readRemoteDownload}=require('../app/src/main/workspace-remote-files.cjs');
const {WorkspaceRemote}=require('../app/src/main/workspace-remote.cjs');

async function temporary(t){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'empty-room-remote-file-test-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  return directory;
}
const sha=data=>crypto.createHash('sha256').update(data).digest('hex');

test('binary and empty downloads preserve exact bytes and their full content hash',async t=>{
  const directory=await temporary(t),file=path.join(directory,'binary.bin');
  const original=Buffer.from([0,255,10,13,128,0,1]);
  const metadata=()=>({path:file});
  await fs.writeFile(file,original);
  const first=await readRemoteDownload(metadata,'registered',{expectedPath:file});
  assert.deepEqual(first.data,original);assert.equal(first.revision,sha(original));
  await fs.writeFile(file,Buffer.alloc(0));
  const empty=await readRemoteDownload(metadata,'registered',{expectedPath:file});
  assert.equal(empty.data.length,0);assert.equal(empty.revision,sha(Buffer.alloc(0)));
  await assert.rejects(readRemoteDownload(metadata,'registered',{expectedPath:file,revision:first.revision}));
});

test('registered path mismatch, directories, oversize files and cancellation return no file',async t=>{
  const directory=await temporary(t),file=path.join(directory,'large.bin');
  await fs.writeFile(file,'content');
  await assert.rejects(readRemoteDownload(()=>({path:file}),'registered',{expectedPath:path.join(directory,'foreign.bin')}));
  await assert.rejects(readRemoteDownload(()=>({path:directory}),'registered',{expectedPath:directory}));
  await assert.rejects(readRemoteDownload(()=>({path:file}),'registered',{expectedPath:file,active:()=>false}));
  const handle=await fs.open(file,'w');try{await handle.truncate(67108865);}finally{await handle.close();}
  await assert.rejects(readRemoteDownload(()=>({path:file}),'registered',{expectedPath:file}));
});

test('replacing the file between path inspection and opening does not return replacement bytes',async t=>{
  const directory=await temporary(t),file=path.join(directory,'selected.bin'),old=path.join(directory,'old.bin');
  await fs.writeFile(file,'original');let replaced=false;
  await assert.rejects(readRemoteDownload(()=>({path:file}),'registered',{expectedPath:file,active:()=>{
    if(!replaced){replaced=true;syncFs.renameSync(file,old);syncFs.writeFileSync(file,'replaced');}
    return true;
  }}));
  assert.equal(await fs.readFile(old,'utf8'),'original');
});

test('a final symbolic link is not a downloadable registered regular file',async t=>{
  const directory=await temporary(t),file=path.join(directory,'original.bin'),link=path.join(directory,'linked.bin');
  await fs.writeFile(file,'content');
  try{await fs.symlink(file,link,'file');}catch(error){if(['EPERM','ENOTSUP','EACCES'].includes(error.code)){t.skip('This environment does not permit creating a file symlink.');return;}throw error;}
  await assert.rejects(readRemoteDownload(()=>({path:link}),'registered',{expectedPath:link}));
});

class Response extends EventEmitter{
  constructor(){super();this.headers=new Map();this.headersSent=false;this.destroyed=false;this.body=Buffer.alloc(0);}
  setHeader(name,value){this.headers.set(name.toLowerCase(),value);}
  writeHead(status){this.statusCode=status;this.headersSent=true;}
  end(value){this.body=Buffer.isBuffer(value)?value:Buffer.from(value||'');this.emit('finish');}
  destroy(){this.destroyed=true;this.emit('close');}
}

function gateway(packets,read){
  const backend={async request(method,params){assert.equal(method,'workspace.runtime.team.remote');assert.equal(params.action,'file.source');assert.equal(params.params.purpose,'download');return packets.shift();}};
  const remote=new WorkspaceRemote(backend,{readDownload:read}),server={listening:true};remote.server=server;
  return {remote,server};
}
const source=revision=>({ok:true,result:{attachment:{id:'registered',path:'C:/private/file.bin',name:'file.bin'},shareRevision:revision}});

test('download authorization is required before IO and again before bytes are returned',async()=>{
  for(const revokedAfterRead of [false,true]){
    let reads=0;const secret=Buffer.from('private file bytes'),packets=revokedAfterRead?[source(1),{ok:false,status:403}]:[{ok:false,status:403}];
    const {remote,server}=gateway(packets,async()=>{reads++;return {path:'C:/private/file.bin',data:secret,revision:sha(secret)};}),res=new Response();
    await remote.filePreview(res,'test-only-token',{shareId:'shared'},server,true);
    assert.equal(res.statusCode,403);assert.equal(reads,revokedAfterRead?1:0);
    assert.equal(res.body.includes(secret),false);assert.equal(res.body.includes(Buffer.from('C:/private')),false);assert.equal(remote.fileReads,0);
  }
});

test('a changed share version rejects data and a valid transfer exposes only attachment bytes',async()=>{
  const data=Buffer.from([0,255,1]),read=async()=>({path:'C:/private/file.bin',data,revision:sha(data)});
  const revoked=gateway([source(1),source(2)],read),denied=new Response();
  await revoked.remote.filePreview(denied,'test-only-token',{shareId:'shared'},revoked.server,true);
  assert.equal(denied.statusCode,409);assert.equal(denied.body.includes(data),false);
  const valid=gateway([source(1),source(1)],read),res=new Response();
  await valid.remote.filePreview(res,'test-only-token',{shareId:'shared'},valid.server,true);
  assert.equal(res.statusCode,200);assert.deepEqual(res.body,data);
  assert.equal(res.headers.get('content-type'),'application/octet-stream');assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal(res.headers.get('content-length'),data.length);
  assert.equal(res.headers.get('x-file-revision'),sha(data));assert.match(res.headers.get('content-disposition'),/^attachment;/);
  assert.equal(JSON.stringify([...res.headers]).includes('C:/private'),false);assert.equal(valid.remote.fileReads,0);
});
