const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {exportTemplate}=require('../app/src/main/workspace-template-export.cjs');

test('template export saves only backend output to the native dialog destination',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'empty-room-export-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const destination=path.join(directory,'template.json'),bundle={format:'empty-room.agent-template',version:1,template:{name:'역할 양식',description:'설명',settings:{name:'담당',instructions:'근거 확인'}}};
  const backend={async request(method,params){assert.equal(method,'workspace.template.export');assert.deepEqual(params,{id:'selected'});return bundle;}};
  const result=await exportTemplate({backend,showSaveDialog:async options=>{assert.equal(options.defaultPath,'empty-room-agent-template.json');return {filePath:destination,canceled:false};},writeFile:fs.writeFile},'selected');
  assert.deepEqual(result,{saved:true});assert.deepEqual(JSON.parse(await fs.readFile(destination,'utf8')),bundle);
});

test('template export cancellation and invalid IDs never write or open an unrelated path',async()=>{
  let opened=0,writes=0;
  const options={backend:{request:async()=>({})},showSaveDialog:async()=>{opened++;return {canceled:true,filePath:'ignored'};},writeFile:async()=>{writes++;}};
  assert.deepEqual(await exportTemplate(options,'selected'),{saved:false});
  for(const id of [null,{},'', 'x'.repeat(101)])await assert.rejects(exportTemplate(options,id));
  assert.equal(opened,1);assert.equal(writes,0);
  await assert.rejects(exportTemplate({...options,backend:{request:async()=>{throw new Error('deleted');}}},'selected'),/deleted/);assert.equal(opened,1);
  await assert.rejects(exportTemplate({...options,showSaveDialog:async()=>({filePath:'chosen',canceled:false}),writeFile:async()=>{throw new Error('disk full');}},'selected'),/disk full/);
});
