const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {exportOfficeText}=require('../app/src/main/workspace-office-export.cjs');

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'empty-room-docx-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source=path.join(root,'source.docx'),destination=path.join(root,'copy.docx');await fs.writeFile(source,'source');
  const revision='a'.repeat(64),bytes=Buffer.from('fixture DOCX transport data'),calls=[];
  const services={attachments:{metadata:()=>({path:source,name:'source.docx'})},backend:{request:async(method,params)=>{calls.push({method,params});return method.endsWith('.export')?{revision,data:bytes.toString('base64')}:{revision};}},showSaveDialog:async()=>({filePath:destination})};
  const params={id:'fixture',revision,edits:[{index:0,original:'before',text:'after'}]};
  return {root,source,destination,revision,bytes,calls,services,params};
}

test('DOCX copy export rechecks the registered source and preserves source bytes',async t=>{
  const f=await fixture(t);assert.deepEqual(await exportOfficeText(f.services,f.params),{saved:true,cleanupPending:false});
  assert.deepEqual(await fs.readFile(f.destination),f.bytes);assert.equal(await fs.readFile(f.source,'utf8'),'source');
  assert.deepEqual(f.calls.map(call=>call.method),['workspace.runtime.officeEdit.export','workspace.runtime.officeEdit.read']);
  assert.equal(f.calls[1].params.revision,f.revision);assert.equal(f.calls[1].params.path,f.source);
  assert.deepEqual((await fs.readdir(f.root)).sort(),['copy.docx','source.docx']);
});

test('DOCX export cancellation never creates a copy and source aliases are rejected',async t=>{
  const f=await fixture(t);f.services.showSaveDialog=async()=>({canceled:true});
  assert.deepEqual(await exportOfficeText(f.services,f.params),{saved:false});
  assert.deepEqual(await fs.readdir(f.root),['source.docx']);
  f.services.showSaveDialog=async()=>({filePath:f.source});await assert.rejects(exportOfficeText(f.services,f.params),/원본과 다른/);
  assert.equal(await fs.readFile(f.source,'utf8'),'source');
});

test('a changed source version during the save dialog prevents final installation',async t=>{
  const f=await fixture(t),request=f.services.backend.request;
  f.services.backend.request=async(method,params)=>{if(method.endsWith('.read'))throw new Error('원본 버전 변경');return request(method,params);};
  await assert.rejects(exportOfficeText(f.services,f.params),/원본 버전 변경/);
  assert.deepEqual(await fs.readdir(f.root),['source.docx']);
});

test('a destination changed during source recheck is preserved',async t=>{
  const f=await fixture(t),request=f.services.backend.request;await fs.writeFile(f.destination,'old');
  f.services.backend.request=async(method,params)=>{if(method.endsWith('.read'))await fs.writeFile(f.destination,'external edit');return request(method,params);};
  await assert.rejects(exportOfficeText(f.services,f.params),/대상 경로가 변경/);
  assert.equal(await fs.readFile(f.destination,'utf8'),'external edit');
  assert.deepEqual((await fs.readdir(f.root)).sort(),['copy.docx','source.docx']);
});

test('expired requests and replaced attachment links cannot save a DOCX copy',async t=>{
  for(const change of ['expired','attachment']){
    const f=await fixture(t);let active=true;f.services.active=()=>active;
    f.services.showSaveDialog=async()=>{if(change==='expired')active=false;else f.services.attachments.metadata=()=>({name:'source.docx',path:path.join(f.root,'other.docx')});return {filePath:f.destination};};
    await assert.rejects(exportOfficeText(f.services,f.params),/만료|연결이 변경/);
    assert.deepEqual(await fs.readdir(f.root),['source.docx']);
  }
});

test('invalid DOCX transport data cannot reach the save dialog',async t=>{
  const f=await fixture(t);let shown=false;f.services.showSaveDialog=async()=>{shown=true;return {canceled:true};};
  f.services.backend.request=async()=>({revision:f.revision,data:'invalid@@'});
  await assert.rejects(exportOfficeText(f.services,f.params),/데이터/);assert.equal(shown,false);
});
