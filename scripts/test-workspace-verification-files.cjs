const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {verificationFile,verificationFiles}=require('../app/src/main/workspace-verification-files.cjs');

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'empty-room-check-files-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,'first.txt'),'first');
  await fs.writeFile(path.join(root,'second.txt'),'second');
  return root;
}

test('verification bundle keeps the same hashes regardless of input order',async t=>{
  const root=await fixture(t);
  const first=await verificationFiles(root,['first.txt','second.txt']);
  const second=await verificationFiles(root,['second.txt','first.txt']);
  assert.equal(first.identity,second.identity);
  assert.equal(first.sha256,second.sha256);
  assert.equal(first.size,11);
  assert.equal(first.files.length,2);
  assert.ok(first.files.every(file=>!Object.hasOwn(file,'ino')&&!Object.hasOwn(file,'requested')));
});

test('verification bundle rejects an earlier file changed while reading a later file',async t=>{
  const root=await fixture(t),open=fs.open.bind(fs);
  const second=await fs.realpath(path.join(root,'second.txt'));
  t.mock.method(fs,'open',async(filename,...args)=>{
    if(filename===second)await fs.writeFile(path.join(root,'first.txt'),'changed original');
    return open(filename,...args);
  });
  await assert.rejects(verificationFiles(root,['first.txt','second.txt']),/앞서 확인한 원본/);
});

test('verification bundle rejects duplicate hardlink aliases',async t=>{
  const root=await fixture(t);
  try{await fs.link(path.join(root,'first.txt'),path.join(root,'alias.txt'));}
  catch(error){if(['EPERM','EACCES','ENOTSUP','EXDEV'].includes(error.code)){t.skip('파일시스템에서 하드링크를 지원하지 않습니다.');return;}throw error;}
  await assert.rejects(verificationFiles(root,['first.txt','alias.txt']),/하드링크/);
});

test('verification bundle rejects a project alias changed between files',async t=>{
  const root=await fixture(t),realpath=fs.realpath.bind(fs),alias=path.join(root,'project-alias');
  let reads=0;
  t.mock.method(fs,'realpath',async(filename,...args)=>{
    if(filename===alias)return ++reads<3?root:path.join(root,'different-project');
    return realpath(filename,...args);
  });
  await assert.rejects(verificationFiles(alias,['first.txt','second.txt']),/프로젝트 경로가 변경/);
});

test('single-file collection rejects cancellation during final path lookup',async t=>{
  const root=await fixture(t),realpath=fs.realpath.bind(fs);let current=true,rootReads=0;
  t.mock.method(fs,'realpath',async(filename,...args)=>{
    const result=await realpath(filename,...args);
    if(filename===root&&++rootReads===2)current=false;
    return result;
  });
  await assert.rejects(verificationFile(root,'first.txt',()=>current),/중단되거나 연결/);
});

test('large verification files stream through a fixed buffer beyond the former 32MiB limit',async t=>{
  const root=await fixture(t),filename=await fs.realpath(path.join(root,'first.txt'));
  const lstat=fs.lstat.bind(fs),open=fs.open.bind(fs),size=33*1024*1024;
  const info={dev:1,ino:10,size,mtimeMs:1,ctimeMs:1,isFile:()=>true,isSymbolicLink:()=>false};
  let maximum=0,closed=0;
  t.mock.method(fs,'lstat',async value=>value===filename?info:lstat(value));
  t.mock.method(fs,'open',async(value,...args)=>value!==filename?open(value,...args):{
    async stat(){return info;},
    async read(buffer,offset,length,position){maximum=Math.max(maximum,buffer.length);const bytesRead=Math.min(length,size-position);buffer.fill(97,offset,offset+bytesRead);return {bytesRead};},
    async close(){closed++;}
  });
  const result=await verificationFile(root,'first.txt');
  const hash=crypto.createHash('sha256'),chunk=Buffer.alloc(65536,97);
  for(let offset=0;offset<size;offset+=chunk.length)hash.update(chunk.subarray(0,Math.min(chunk.length,size-offset)));
  assert.equal(result.size,size);assert.equal(result.sha256,hash.digest('hex'));assert.equal(maximum,65536);assert.equal(closed,1);
});

test('verification bundle accepts more than sixteen files and rejects over one hundred',async t=>{
  const root=await fixture(t),names=Array.from({length:17},(_,index)=>'item-'+index+'.txt');
  for(const name of names)await fs.writeFile(path.join(root,name),name);
  const result=await verificationFiles(root,names);
  assert.equal(result.files.length,17);
  assert.equal(result.size,names.reduce((size,name)=>size+Buffer.byteLength(name),0));
  await assert.rejects(verificationFiles(root,Array(101).fill('first.txt')),/1~100개/);
});

test('single-file result is not returned if cancellation arrives while closing the handle',async t=>{
  const root=await fixture(t),open=fs.open.bind(fs);let current=true,closed=0;
  t.mock.method(fs,'open',async(...args)=>{
    const handle=await open(...args);
    return {stat:()=>handle.stat(),read:(...values)=>handle.read(...values),async close(){await handle.close();closed++;current=false;}};
  });
  await assert.rejects(verificationFile(root,'first.txt',()=>current),/중단되거나 연결/);
  assert.equal(closed,1);
});
