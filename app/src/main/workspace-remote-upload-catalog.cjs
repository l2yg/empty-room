const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');

function managedPath(id,file,root){
  if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id)||typeof file!=='string'||!path.isAbsolute(file)||typeof root!=='string'||!path.isAbsolute(root))throw new Error('업로드 등록 ID와 저장 위치를 확인해주세요.');
  const directory=fs.realpathSync(root),stat=fs.lstatSync(root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||path.dirname(file)!==directory||!new RegExp('^'+id+'\\.data\\.[a-z0-9]{1,12}$').test(path.basename(file)))throw new Error('업로드 전용 파일만 등록·정리할 수 있습니다.');
}

function persist(attachments,next){
  const catalog=attachments.catalog,parent=path.dirname(catalog),directory=fs.lstatSync(parent);
  if(!directory.isDirectory()||directory.isSymbolicLink())throw new Error('첨부 카탈로그 디렉터리를 확인해주세요.');
  try{const stat=fs.lstatSync(catalog);if(!stat.isFile()||stat.isSymbolicLink())throw new Error('첨부 카탈로그의 일반 파일을 확인해주세요.');}catch(error){if(error.code!=='ENOENT')throw error;}
  const temporary=catalog+'.remote-'+crypto.randomUUID();let descriptor;
  try{
    descriptor=fs.openSync(temporary,'wx',0o600);fs.writeFileSync(descriptor,JSON.stringify([...next.values()]),'utf8');fs.fsyncSync(descriptor);fs.closeSync(descriptor);descriptor=undefined;
    fs.renameSync(temporary,catalog);
    attachments.items=next;
  }catch(error){
    if(descriptor!==undefined)try{fs.closeSync(descriptor);}catch{}
    try{fs.unlinkSync(temporary);}catch{}
    throw error;
  }
}

function registerRemoteUpload(attachments,record,root){
  if(!record||record.kind!=='file'||typeof record.name!=='string'||!record.name.trim()||[...record.name].length>200||/[\\/\x00-\x1f\x7f]/.test(record.name)||!Number.isSafeInteger(record.size)||record.size<0||record.size>67108864)throw new Error('호스트가 확인한 업로드 첨부 정보를 사용해주세요.');
  managedPath(record.id,record.path,root);
  const stat=fs.lstatSync(record.path);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==record.size||fs.realpathSync(record.path)!==record.path)throw new Error('저장한 업로드 파일이 변경됐습니다.');
  const item=Object.fromEntries(['id','path','name','kind','size'].map(key=>[key,record[key]])),existing=attachments.items.get(record.id);
  if(existing&&(Object.keys(existing).length!==Object.keys(item).length||Object.keys(item).some(key=>existing[key]!==item[key])))throw new Error('같은 첨부 ID의 기존 등록을 변경할 수 없습니다.');
  const next=new Map(attachments.items);next.set(item.id,item);persist(attachments,next);
  return {...item};
}

function removeRemoteUpload(attachments,id,root){
  if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))throw new Error('업로드 정리 ID를 확인해주세요.');
  const item=attachments.items.get(id);if(!item)return {removed:false,missing:true};
  managedPath(id,item.path,root);
  const next=new Map(attachments.items);next.delete(id);persist(attachments,next);
  return {removed:true};
}

module.exports={registerRemoteUpload,removeRemoteUpload};
