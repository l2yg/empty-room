const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {sameFile}=require('./workspace-exports.cjs');
const {WorkspaceVideoProcess}=require('./workspace-video-process.cjs');

const state=info=>[info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs];
const equal=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
async function targetState(filename){
  try{const info=await fs.lstat(filename);if(!info.isFile()||info.isSymbolicLink())throw new Error('일반 파일 또는 새 저장 경로를 선택해주세요.');return state(info);}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}

async function videoSnapshot(attachments,id,active=()=>true){
  if(typeof id!=='string'||!id||id.length>512)throw new Error('등록된 영상을 선택해주세요.');
  const item=attachments.get(id),deadline=performance.now()+10000;
  if(!/\.(mp4|webm|ogv)$/i.test(item.name||item.path))throw new Error('MP4·WebM·OGV 영상을 선택해주세요. 실제 코덱 지원은 Windows 구성에 따릅니다.');
  const check=()=>{if(!active()||performance.now()>deadline)throw new Error('영상 원본 확인이 취소됐거나 10초 기한을 넘었습니다.');};check();
  const entry=await fs.lstat(item.path);check();
  if(!entry.isFile()||entry.isSymbolicLink()||!Number.isSafeInteger(entry.size)||entry.size<1||entry.size>512*1024*1024)throw new Error('영상 구간 편집은 일반 파일 최대 512MiB를 지원합니다.');
  const filename=await fs.realpath(item.path),handle=await fs.open(filename,'r');let result;
  try{
    const before=await handle.stat();check();if(!equal(state(entry),state(before)))throw new Error('영상 원본이 바뀌었습니다. 다시 열어주세요.');
    const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536);let offset=0;
    while(offset<before.size){check();const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,before.size-offset),offset);if(!bytesRead)throw new Error('영상 원본 길이가 변경됐습니다.');hash.update(buffer.subarray(0,bytesRead));offset+=bytesRead;}
    const after=await handle.stat(),current=await fs.lstat(item.path);check();
    if(current.isSymbolicLink()||!current.isFile()||!equal(state(before),state(after))||!equal(state(before),state(current))||await fs.realpath(item.path)!==filename)throw new Error('확인 중 영상 원본이 변경됐습니다. 다시 열어주세요.');
    result={item,filename,revision:hash.digest('hex')};
  }finally{await handle.close();}
  check();return result;
}

class WorkspaceVideoEdits{
  constructor({processor=new WorkspaceVideoProcess()}={}){this.processor=processor;this.job=null;this.closed=false;this.receipts=new WeakMap();}
  run(owner,params,services){
    if(this.closed||owner.isDestroyed()||this.processor.platform!=='win32')return Promise.reject(new Error('영상 구간 사본은 Windows에서 지원합니다.'));
    if(!params||Object.keys(params).some(key=>!['id','jobId','action','revision','start','end','quality'].includes(key))||typeof params.jobId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(params.jobId)||!['inspect','trim'].includes(params.action)||typeof params.id!=='string'||!params.id||params.id.length>512)return Promise.reject(new Error('영상 요청 식별자와 등록 파일을 확인해주세요.'));
    if(params.action==='inspect'&&['revision','start','end','quality'].some(key=>params[key]!==undefined)||params.action==='trim'&&(typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)||!Number.isFinite(params.start)||!Number.isFinite(params.end)||params.start<0||params.end<=params.start||params.end>3600||!['hd720p','hd1080p'].includes(params.quality)))return Promise.reject(new Error('영상 원본 버전·구간·화질을 확인해주세요.'));
    const fingerprint=JSON.stringify(Object.keys(params).sort().map(key=>[key,params[key]])),receipt=this.receipts.get(owner)?.get(params.jobId);
    if(receipt){if(receipt.fingerprint!==fingerprint)return Promise.reject(new Error('완료한 영상 요청의 내용을 바꿀 수 없습니다.'));return receipt.error?Promise.reject(new Error(receipt.error)):Promise.resolve(structuredClone(receipt.result));}
    if(this.job){if(this.job.owner===owner&&this.job.id===params.jobId&&this.job.fingerprint===fingerprint)return this.job.promise;return Promise.reject(new Error('이전 영상 처리의 종료를 기다려주세요.'));}
    const job={owner,id:params.jobId,fingerprint,cancelled:false};this.job=job;
    job.cancel=()=>{job.cancelled=true;this.processor.cancel(owner,job.id);};owner.once('destroyed',job.cancel);
    const active=()=>!this.closed&&!job.cancelled&&!owner.isDestroyed()&&this.job===job;
    const remember=(result,error)=>{if(owner.isDestroyed())return;let receipts=this.receipts.get(owner);if(!receipts){receipts=new Map();this.receipts.set(owner,receipts);}receipts.set(job.id,{fingerprint,result,error});while(receipts.size>64)receipts.delete(receipts.keys().next().value);};
    job.promise=Promise.resolve().then(()=>this.perform(owner,params,services,active)).then(result=>{remember(structuredClone(result));return result;},error=>{const failure=error?.code?new Error('영상 파일을 읽거나 사본을 저장하지 못했습니다. 파일 접근 권한과 저장 폴더를 확인해주세요.'):error;remember(undefined,failure.message);throw failure;}).finally(()=>{owner.removeListener('destroyed',job.cancel);if(this.job===job)this.job=null;});
    return job.promise;
  }
  async perform(owner,params,{attachments,showSaveDialog},active){
    const check=()=>{if(!active())throw new Error('영상 처리 준비가 취소됐습니다.');};
    const initial=await videoSnapshot(attachments,params.id,active);check();
    if(params.action==='trim'&&initial.revision!==params.revision)throw new Error('영상 원본이 변경됐습니다. 미리보기를 다시 열어주세요.');
    const metadata=await this.processor.run(owner,{jobId:params.jobId,action:'inspect',input:initial.filename});check();
    const verified=await videoSnapshot(attachments,params.id,active);check();
    if(verified.revision!==initial.revision||verified.filename!==initial.filename)throw new Error('분석 중 영상 원본이 변경됐습니다.');
    if(params.action==='inspect')return {...metadata,revision:initial.revision};
    if(params.end>metadata.duration)throw new Error('선택 구간이 영상 길이를 넘었습니다.');
    const name=path.parse(path.basename(initial.item.name||initial.filename)).name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'video';
    const destination=await showSaveDialog({title:'영상 선택 구간 MP4 사본 저장',defaultPath:name+'-구간.mp4',filters:[{name:'MP4 영상',extensions:['mp4']}]});check();
    if(destination.canceled||!destination.filePath)return {saved:false};
    const filename=destination.filePath;if(path.extname(filename).toLowerCase()!=='.mp4')throw new Error('MP4 사본의 확장자를 사용해주세요.');
    if(sameFile(initial.filename,filename))throw new Error('원본과 다른 저장 위치를 선택해주세요.');
    const expected=await targetState(filename);check();
    const temporary=path.join(path.dirname(filename),'.room-video-'+crypto.randomUUID()+'.mp4');let created=false,installed=false,result,monitor,monitorTask=Promise.resolve(),monitorError=null;
    try{
      const reservation=await fs.open(temporary,'wx',0o600);created=true;let reserved;try{reserved=await reservation.stat();}finally{await reservation.close();}check();
      const current=await videoSnapshot(attachments,params.id,active);check();if(current.revision!==initial.revision||current.filename!==initial.filename)throw new Error('저장 준비 중 원본 영상이 변경됐습니다.');
      let monitoring=false;
      monitor=setInterval(()=>{if(monitoring||!active())return;monitoring=true;monitorTask=(async()=>{try{const info=await fs.lstat(temporary);if(active()&&(!info.isFile()||info.isSymbolicLink()||info.size>1024*1024*1024)){monitorError=new Error('영상 임시 사본이 1GiB를 넘었거나 교체됐습니다.');this.processor.cancel(owner,params.jobId);}}catch{if(active()){monitorError=new Error('영상 임시 사본 상태를 확인하지 못했습니다.');this.processor.cancel(owner,params.jobId);}}finally{monitoring=false;}})();},1000);
      await this.processor.run(owner,{jobId:params.jobId,action:'trim',input:current.filename,output:temporary,start:params.start,end:params.end,quality:params.quality});clearInterval(monitor);await monitorTask;check();if(monitorError)throw monitorError;
      const info=await fs.lstat(temporary);if(!info.isFile()||info.isSymbolicLink()||info.dev!==reserved.dev||info.ino!==reserved.ino||info.size<24||info.size>1024*1024*1024)throw new Error('변환한 영상 사본의 파일 상태를 확인하지 못했습니다.');
      const rendered=await this.processor.run(owner,{jobId:params.jobId,action:'inspect',input:temporary});check();
      if(!Number.isFinite(rendered.duration)||rendered.duration<=0||Math.abs(rendered.duration-(params.end-params.start))>.25)throw new Error('변환 사본의 재생 길이가 선택 구간과 0.25초 넘게 다릅니다. 사본을 저장하지 않았습니다.');
      const finalSource=await videoSnapshot(attachments,params.id,active);check();if(finalSource.revision!==initial.revision||finalSource.filename!==initial.filename)throw new Error('변환 중 원본 영상이 변경돼 사본을 저장하지 않았습니다.');
      const output=await fs.open(temporary,'r+');try{const header=Buffer.alloc(12),{bytesRead}=await output.read(header,0,12,0);if(bytesRead!==12||header.toString('latin1',4,8)!=='ftyp')throw new Error('변환한 MP4 헤더를 확인하지 못했습니다.');await output.sync();if(!equal(state(await output.stat()),state(info)))throw new Error('변환 사본이 확인 중 변경됐습니다.');}finally{await output.close();}check();
      if(sameFile(initial.filename,filename)||!equal(await targetState(filename),expected)||!equal(state(await fs.lstat(temporary)),state(info)))throw new Error('저장 준비 중 원본 또는 대상 파일이 변경됐습니다.');check();
      if(expected===null)await fs.link(temporary,filename);else await fs.rename(temporary,filename);installed=true;
      result={saved:true,start:params.start,end:params.end,quality:params.quality,cleanupPending:false};return result;
    }finally{
      clearInterval(monitor);await monitorTask;
      if(created)try{await fs.unlink(temporary);}catch(error){if(error.code!=='ENOENT'){if(installed)result.cleanupPending=true;else throw new Error('영상 임시 파일 정리를 확인하지 못했습니다. 선택한 저장 폴더를 확인해주세요.');}}
    }
  }
  cancel(owner,id){if(typeof id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))throw new Error('취소할 영상 요청을 확인해주세요.');const matched=this.job?.owner===owner&&this.job.id===id;if(matched)this.job.cancel();return {cancelRequested:matched};}
  async close(){this.closed=true;const job=this.job;if(job)job.cancel();await this.processor.close();if(job)await job.promise.catch(()=>{});}
}
module.exports={WorkspaceVideoEdits,videoSnapshot};
