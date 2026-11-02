const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');

async function readRemoteDownload(metadata,id,{expectedPath,revision,active=()=>true}){
  const deadline=performance.now()+30000;
  const item=metadata(id),file=item.path;
  if(file!==expectedPath||!path.isAbsolute(file))throw new Error('등록된 파일 경로가 변경됐습니다.');
  if(revision!==undefined&&(typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision)))throw new Error('파일 버전을 확인해주세요.');
  const beforePath=await fs.promises.lstat(file,{bigint:true});
  if(!beforePath.isFile()||beforePath.isSymbolicLink()||beforePath.size>67108864n)throw new Error('64MiB 이하의 일반 파일만 내려받을 수 있습니다.');
  if(!active())throw new Error('파일 요청이 종료됐습니다.');
  const handle=await fs.promises.open(file,'r');let result;
  try{
    const before=await handle.stat({bigint:true});
    if(!active()||performance.now()>deadline)throw new Error('파일 읽기가 중단됐습니다.');
    if(!before.isFile()||before.dev!==beforePath.dev||before.ino!==beforePath.ino||before.size!==beforePath.size||before.mtimeNs!==beforePath.mtimeNs||before.ctimeNs!==beforePath.ctimeNs)throw new Error('파일을 여는 동안 원본이 변경됐습니다.');
    const data=Buffer.alloc(Number(before.size)),hash=crypto.createHash('sha256');let offset=0;
    while(offset<data.length){
      if(!active()||performance.now()>deadline)throw new Error('파일 읽기가 중단됐습니다.');
      const {bytesRead}=await handle.read({buffer:data,offset,length:Math.min(262144,data.length-offset),position:offset});
      if(!bytesRead)throw new Error('파일이 도중에 잘렸습니다.');
      hash.update(data.subarray(offset,offset+bytesRead));offset+=bytesRead;
    }
    const after=await handle.stat({bigint:true}),afterPath=await fs.promises.lstat(file,{bigint:true});
    if(!active()||performance.now()>deadline||!afterPath.isFile()||afterPath.isSymbolicLink()||before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs||after.dev!==afterPath.dev||after.ino!==afterPath.ino||after.size!==afterPath.size||after.mtimeNs!==afterPath.mtimeNs||after.ctimeNs!==afterPath.ctimeNs)throw new Error('읽는 동안 원본이 변경됐습니다.');
    const fingerprint=hash.digest('hex');
    if(revision!==undefined&&revision!==fingerprint)throw new Error('미리보기 이후 파일 내용이 변경됐습니다.');
    result={path:file,data,revision:fingerprint};
  }finally{await handle.close();}
  if(!active()||performance.now()>deadline)throw new Error('파일 읽기가 중단됐습니다.');
  const finalPath=await fs.promises.lstat(file,{bigint:true});
  if(!finalPath.isFile()||finalPath.isSymbolicLink()||['dev','ino','size','mtimeNs','ctimeNs'].some(key=>finalPath[key]!==beforePath[key])||metadata(id).path!==file)throw new Error('파일을 닫는 동안 원본이나 등록 경로가 변경됐습니다.');
  if(!active()||performance.now()>deadline)throw new Error('파일 읽기가 중단됐습니다.');
  return result;
}

module.exports={readRemoteDownload};
