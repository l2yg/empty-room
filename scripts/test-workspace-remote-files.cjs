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

test('download completion rejects cancellation replacement and catalog changes during handle close',async t=>{
  const directory=await temporary(t),file=path.join(directory,'close.bin'),replacement=path.join(directory,'replacement.bin'),open=fs.open;
  for(const change of ['cancel','replace','catalog']){
    await fs.writeFile(file,'original');await fs.writeFile(replacement,'replacement');let active=true,registered=file,closed=0;
    fs.open=async(...args)=>{const handle=await open(...args),close=handle.close.bind(handle);handle.close=async()=>{closed++;await close();if(change==='cancel')active=false;if(change==='replace')await fs.rename(replacement,file);if(change==='catalog')registered=replacement;};return handle;};
    try{await assert.rejects(readRemoteDownload(()=>({path:registered}),'registered',{expectedPath:file,active:()=>active}));assert.equal(closed,1);}finally{fs.open=open;}
  }
});

test('download completion rejects a catalog lookup failure after closing without leaking bytes',async t=>{
  const directory=await temporary(t),file=path.join(directory,'catalog.bin'),open=fs.open;await fs.writeFile(file,'original');let closed=false;
  fs.open=async(...args)=>{const handle=await open(...args),close=handle.close.bind(handle);handle.close=async()=>{await close();closed=true;};return handle;};
  try{await assert.rejects(readRemoteDownload(()=>{if(closed)throw new Error('fixture catalog missing');return {path:file};},'registered',{expectedPath:file}),/fixture catalog missing/);assert.equal(closed,true);}finally{fs.open=open;}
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

function uploadRequest(overrides={}){
  return {method:'POST',url:'/upload',headers:{host:'room.example',origin:'https://room.example',authorization:'Bearer ert_'+'a'.repeat(32)+'.'+'b'.repeat(43),'content-type':'application/octet-stream','x-share-id':'c'.repeat(32),'x-upload-id':'d'.repeat(32),'x-file-name':encodeURIComponent('자료.bin'),'x-file-size':'3','x-file-sha256':sha(Buffer.from('abc')),'content-length':'3',...overrides},socket:{remoteAddress:'127.0.0.1'},aborted:false,
    iterator(){return (async function*(){yield Buffer.from('abc');})();},destroy(){this.aborted=true;}};
}

test('public upload validates origin, authentication, encoding and declared limits before receiving bytes',async()=>{
  const invalid=[{origin:'https://foreign.example'},{authorization:''},{'content-type':'application/json'},{'content-encoding':'gzip'},{'x-share-id':'bad'},{'x-upload-id':'bad'},{'x-file-name':'%'},{'x-file-size':'67108865'},{'content-length':'2'},{'x-file-sha256':'bad'}];
  for(const headers of invalid){
    let calls=0;const remote=new WorkspaceRemote(null,{uploadBridge:{async receive(){calls++;throw new Error('must not receive');}}});remote.server={listening:true};
    const req=uploadRequest(headers),res=new Response();await remote.handle(req,res);
    assert.ok([400,401,403,415].includes(res.statusCode));assert.equal(calls,0);assert.equal(remote.uploading,0);assert.equal(remote.pending,0);
  }
});

test('public upload forwards only fixed metadata and releases slots after success or an unknown outcome',async()=>{
  for(const fail of [false,true]){
    let calls=0;const remote=new WorkspaceRemote(null,{uploadBridge:{async receive(token,params,chunks,{active}){
      calls++;assert.match(token,/^ert_/);assert.deepEqual(Object.keys(params).sort(),['name','operationId','sha256','shareId','size']);assert.equal(params.name,'자료.bin');assert.equal(active(),true);
      const received=[];for await(const chunk of chunks)received.push(chunk);assert.equal(Buffer.concat(received).toString(),'abc');
      if(fail)throw new Error('C:/private/secret-location');return {id:'e'.repeat(32),state:'ready',artifactId:'team-upload:'+'e'.repeat(32)};
    }}});remote.server={listening:true};const res=new Response();await remote.handle(uploadRequest(),res);
    assert.equal(calls,1);assert.equal(res.statusCode,fail?409:200);assert.equal(res.headers.get('connection'),'close');assert.equal(res.headers.get('cache-control'),'no-store');assert.equal(res.body.includes(Buffer.from('C:/private')),false);assert.equal(remote.uploading,0);assert.equal(remote.pending,0);
  }
});

test('an occupied upload slot and a stopped listener never call the upload bridge',async()=>{
  let calls=0;const remote=new WorkspaceRemote(null,{uploadBridge:{async receive(){calls++;}}});remote.server={listening:true};remote.uploading=1;
  const busy=new Response();await remote.handle(uploadRequest(),busy);assert.equal(busy.statusCode,429);assert.equal(calls,0);assert.equal(remote.uploading,1);assert.equal(remote.pending,0);
  remote.uploading=0;remote.server.listening=false;await remote.handle(uploadRequest(),new Response());assert.equal(calls,0);assert.equal(remote.uploading,0);assert.equal(remote.pending,0);
});

test('public upload history accepts only a page location and forwards the authenticated principal',async()=>{
  const packets=[],remote=new WorkspaceRemote({async request(method,packet){assert.equal(method,'workspace.runtime.team.remote');packets.push(packet);return {ok:true,result:{items:[],beforeId:null}};}});remote.server={listening:true};
  const send=async params=>{const req=uploadRequest({'content-type':'application/json'});req.url='/api';const body=Buffer.from(JSON.stringify({action:'upload.list',params}));req.headers['content-length']=String(body.length);req.iterator=()=> (async function*(){yield body;})();const res=new Response();await remote.handle(req,res);return res;};
  const valid=await send({beforeId:'e'.repeat(32)});assert.equal(valid.statusCode,200);assert.equal(packets.length,1);assert.equal(packets[0].action,'upload.list');assert.deepEqual(packets[0].params,{beforeId:'e'.repeat(32)});assert.match(packets[0].token,/^ert_/);
  for(const params of [{memberId:'foreign'},{teamId:'foreign'},{path:'C:/private'},{operationId:'d'.repeat(32)},{beforeId:[]},{beforeId:''}])assert.equal((await send(params)).statusCode,400);
  assert.equal(packets.length,1);assert.equal(remote.pending,0);
});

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
