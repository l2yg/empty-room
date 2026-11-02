const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {sameFile}=require('./workspace-exports.cjs');

async function targetState(filename){
  try{const info=await fs.lstat(filename);if(!info.isFile()||info.isSymbolicLink())throw new Error('일반 파일 또는 새 DOCX 저장 경로를 선택해주세요.');return [info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs];}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
async function exportOfficeText({attachments,backend,showSaveDialog,active=()=>true},params){
  if(!params||Array.isArray(params)||Object.keys(params).some(key=>!['id','revision','edits'].includes(key))||typeof params.id!=='string'||!params.id||params.id.length>512||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)||!Array.isArray(params.edits)||!params.edits.length||params.edits.length>1000||JSON.stringify(params).length>2000000)throw new Error('DOCX 첨부·원본 버전·편집 한도를 확인해주세요.');
  const check=()=>{if(!active())throw new Error('DOCX 사본 저장 요청이 만료됐습니다.');};check();
  const source=attachments.metadata(params.id);if(!/\.docx$/i.test(source.name))throw new Error('등록된 DOCX를 선택해주세요.');
  const linked=()=>{check();if(attachments.metadata(params.id).path!==source.path)throw new Error('DOCX 첨부 연결이 변경됐습니다.');};
  let temporary,created=false,installed=false,handle=null,result;
  try{
    const prepared=await backend.request('workspace.runtime.officeEdit.export',{path:source.path,revision:params.revision,edits:params.edits});linked();
    if(prepared?.revision!==params.revision||typeof prepared.data!=='string'||prepared.data.length>28*1024*1024)throw new Error('DOCX 사본의 원본 버전·크기를 확인하지 못했습니다.');
    const bytes=Buffer.from(prepared.data,'base64');if(!bytes.length||bytes.length>20*1024*1024||bytes.toString('base64')!==prepared.data)throw new Error('DOCX 사본 데이터를 확인하지 못했습니다.');
    const name=path.parse(path.basename(source.name)).name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'document';
    const selected=await showSaveDialog({title:'DOCX 편집 사본 저장 · 원본 유지',defaultPath:name+'-편집본.docx',filters:[{name:'Word 문서 사본',extensions:['docx']}]});linked();
    if(selected.canceled||!selected.filePath)return {saved:false};
    const filename=selected.filePath;if(path.extname(filename).toLowerCase()!=='.docx')throw new Error('DOCX 확장자로 사본을 저장해주세요.');
    if(sameFile(source.path,filename))throw new Error('원본과 다른 저장 위치를 선택해주세요.');
    const expected=await targetState(filename);linked();
    temporary=path.join(path.dirname(filename),'.room-docx-'+crypto.randomUUID()+'.tmp');handle=await fs.open(temporary,'wx',0o600);created=true;
    for(let offset=0;offset<bytes.length;){linked();const {bytesWritten}=await handle.write(bytes,offset,Math.min(256*1024,bytes.length-offset),offset);if(!bytesWritten)throw new Error('DOCX 임시 사본을 쓰지 못했습니다.');offset+=bytesWritten;}
    await handle.sync();const staged=await handle.stat();await handle.close();handle=null;linked();
    const current=await backend.request('workspace.runtime.officeEdit.read',{path:source.path,revision:params.revision,offset:0});linked();
    if(current?.revision!==params.revision)throw new Error('저장 준비 중 DOCX 원본이 변경됐습니다.');
    const info=await fs.lstat(temporary);linked();if(!info.isFile()||info.isSymbolicLink()||info.dev!==staged.dev||info.ino!==staged.ino||info.size!==staged.size||info.mtimeMs!==staged.mtimeMs||info.ctimeMs!==staged.ctimeMs)throw new Error('DOCX 임시 사본이 변경됐습니다.');
    if(sameFile(source.path,filename)||JSON.stringify(await targetState(filename))!==JSON.stringify(expected))throw new Error('저장 준비 중 원본 또는 대상 경로가 변경됐습니다.');linked();
    if(expected===null)await fs.link(temporary,filename);else await fs.rename(temporary,filename);installed=true;
    result={saved:true,cleanupPending:false};return result;
  }catch(error){if(error?.code)throw new Error('DOCX 사본을 저장하지 못했습니다. 파일 접근 권한과 저장 폴더를 확인해주세요.');throw error;}
  finally{
    try{if(handle)await handle.close();}finally{if(created)try{await fs.unlink(temporary);}catch(error){if(error.code!=='ENOENT'){if(installed)result.cleanupPending=true;else throw new Error('DOCX 임시 파일 정리를 확인하지 못했습니다. 저장 폴더를 확인해주세요.');}}}
  }
}
module.exports={exportOfficeText};
