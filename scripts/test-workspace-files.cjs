const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {registerProjectFiles}=require('../app/src/main/workspace-files.cjs');
const {ChatAttachments}=require('../app/src/main/chat-attachments.cjs');

test('registered text artifacts preview as UTF-8 with explicit truncation and binary fallback',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-preview-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const attachments=new ChatAttachments({getPath:()=>directory}),file=path.join(directory,'result.txt');
  fs.writeFileSync(file,'한글 결과');
  const item=attachments.register([file])[0];assert.equal(attachments.preview(item.id).text,'한글 결과');
  fs.writeFileSync(file,'가'.repeat(30001));
  const long=attachments.preview(item.id);assert.equal(long.text.length,30000);assert.equal(long.truncated,true);
  fs.writeFileSync(file,Buffer.from([0xff,0xfe,0x00]));assert.equal(attachments.preview(item.id).text,undefined);
  fs.writeFileSync(file,Buffer.alloc(4*1024*1024+1,65));assert.equal(attachments.preview(item.id).text,undefined);
  const binary=path.join(directory,'binary.bin');fs.writeFileSync(binary,'not a text extension');
  assert.equal(attachments.preview(attachments.register([binary])[0].id).text,undefined);
});

test('artifact registration excludes missing, directory and outside-project paths',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-files-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const root=path.join(directory,'project');fs.mkdirSync(root);
  const inside=path.join(root,'result.txt'),outside=path.join(directory,'private.txt');
  fs.writeFileSync(inside,'result');fs.writeFileSync(outside,'private');
  const seen=[],attachments={register(files){seen.push(...files);return files.map(file=>({id:file,path:file}));}};
  const result=registerProjectFiles({projectRoot:root},['result.txt','result.txt','../private.txt',outside,'missing.txt','.',null],{home:directory,attachments});
  assert.deepEqual(seen,[fs.realpathSync(inside)]);assert.equal(result.length,1);
});

test('artifact registration resolves junction targets before granting access',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-junction-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const root=path.join(directory,'project'),outside=path.join(directory,'outside');
  fs.mkdirSync(root);fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'private.txt'),'private');
  fs.symlinkSync(outside,path.join(root,'linked'),process.platform==='win32'?'junction':'dir');
  const result=registerProjectFiles({projectRoot:root},['linked/private.txt'],{home:directory,attachments:{register(){assert.fail('outside file was registered');}}});
  assert.deepEqual(result,[]);
});
