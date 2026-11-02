const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {sameFile}=require('./workspace-exports.cjs');
const {gainAt}=require('../renderer/workspace-audio-envelope.js');

function waveInfo(bytes){
  if(bytes.length<44||bytes.toString('latin1',0,4)!=='RIFF'||bytes.toString('latin1',8,12)!=='WAVE'||bytes.readUInt32LE(4)!==bytes.length-8)throw new Error('일반 RIFF/WAVE 파일의 길이와 헤더를 확인해주세요.');
  let format=null,data=null,fact=null,offset=12,count=0;
  while(offset<bytes.length){
    if(++count>2048||offset+8>bytes.length)throw new Error('WAV 청크 개수나 헤더가 잘못됐습니다.');
    const kind=bytes.toString('latin1',offset,offset+4),size=bytes.readUInt32LE(offset+4),start=offset+8,end=start+size;
    if(end+(size%2)>bytes.length)throw new Error('WAV 청크가 파일 범위를 벗어납니다.');
    if(kind==='fmt '){
      if(format||data||![16,18,40].includes(size))throw new Error('WAV의 형식 청크 크기·순서를 확인해주세요.');
      const tag=bytes.readUInt16LE(start),extended=tag===65534;
      const subtype=extended&&size===40?bytes.subarray(start+24,start+40).toString('hex'):null,floating=tag===3||subtype==='0300000000001000800000aa00389b71';
      if(extended?size!==40||bytes.readUInt16LE(start+16)!==22||!['0100000000001000800000aa00389b71','0300000000001000800000aa00389b71'].includes(subtype):![1,3].includes(tag)||size===40||size===18&&bytes.readUInt16LE(start+16)!==0||floating&&size!==18)throw new Error('정수 PCM 또는 32비트 IEEE 부동소수점 WAV만 구간 편집할 수 있습니다.');
      const channels=bytes.readUInt16LE(start+2),sampleRate=bytes.readUInt32LE(start+4),byteRate=bytes.readUInt32LE(start+8),blockAlign=bytes.readUInt16LE(start+12),bitsPerSample=bytes.readUInt16LE(start+14);
      if(channels<1||channels>(extended?8:2)||!(floating?[32]:extended?[8,16,24,32]:[8,16]).includes(bitsPerSample)||sampleRate<1||sampleRate>384000||blockAlign!==channels*bitsPerSample/8||byteRate!==sampleRate*blockAlign)throw new Error('WAV 채널·샘플 크기·블록 정렬을 지원하지 않습니다. 부동소수점은 32비트, 기본 WAV는 최대 2채널, 확장 WAV는 최대 8채널입니다.');
      const validBitsPerSample=extended?bytes.readUInt16LE(start+18):bitsPerSample,channelMask=extended?bytes.readUInt32LE(start+20):0;
      let speakers=0;for(let mask=channelMask;mask;mask>>>=1)speakers+=mask&1;
      if(validBitsPerSample<1||validBitsPerSample>bitsPerSample||floating&&validBitsPerSample!==32||channelMask&&(channelMask>0x3ffff||speakers!==channels))throw new Error('확장 WAV의 유효 비트 수나 채널 배치가 형식과 일치하지 않습니다.');
      format={channels,sampleRate,blockAlign,bitsPerSample,validBitsPerSample,channelMask,extended,floating,formatStart:start,formatSize:extended?40:floating?18:16};
    }else if(kind==='fact'&&format?.floating){
      if(fact!==null||size<4)throw new Error('부동소수점 WAV의 fact 청크를 확인해주세요.');
      fact=bytes.readUInt32LE(start);
    }else if(kind==='data'){
      if(!format||data||!size||size%format.blockAlign)throw new Error('WAV 오디오 데이터의 순서·개수·샘플 경계를 확인해주세요.');
      data={dataStart:start,dataSize:size};
    }
    offset=end+(size%2);
  }
  if(!format||!data)throw new Error('WAV 형식 또는 오디오 데이터가 없습니다.');
  if(format.floating&&fact!==data.dataSize/format.blockAlign)throw new Error('부동소수점 WAV의 fact 샘플 수가 오디오 길이와 다르거나 누락됐습니다.');
  return {...format,...data,frames:data.dataSize/format.blockAlign,duration:data.dataSize/format.blockAlign/format.sampleRate};
}
async function readWave(attachments,id,active=()=>true){
  if(!active())throw new Error('오디오 분석 요청이 취소됐습니다.');
  if(typeof id!=='string'||!id||id.length>512)throw new Error('편집할 등록 오디오를 선택해주세요.');
  const item=attachments.get(id);
  if(!/\.wav$/i.test(item.name||item.path))throw new Error('구간 사본 저장은 WAV 파일만 지원합니다.');
  const handle=await fs.promises.open(item.path,'r');
  try{
    const before=await handle.stat();if(!active())throw new Error('오디오 분석 요청이 취소됐습니다.');
    if(!before.isFile()||!Number.isSafeInteger(before.size)||before.size<44||before.size>64*1024*1024)throw new Error('WAV 구간 편집은 최대 64MiB 파일을 지원합니다.');
    const bytes=Buffer.alloc(before.size);let offset=0;
    while(offset<bytes.length){if(!active())throw new Error('오디오 분석 요청이 취소됐습니다.');const result=await handle.read(bytes,offset,Math.min(256*1024,bytes.length-offset),offset);if(!result.bytesRead)throw new Error('오디오를 읽는 동안 파일 길이가 바뀌었습니다.');offset+=result.bytesRead;}
    const info=waveInfo(bytes);
    if(info.floating)for(let sample=0;sample<info.dataSize/4;sample++){
      if(!Number.isFinite(bytes.readFloatLE(info.dataStart+sample*4)))throw new Error('부동소수점 WAV에 NaN 또는 무한대 샘플이 있습니다. 원본은 변경하지 않습니다.');
      if(sample%32768===0){await new Promise(resolve=>setImmediate(resolve));if(!active())throw new Error('오디오 분석 요청이 취소됐습니다.');}
    }
    const after=await handle.stat(),current=await fs.promises.stat(item.path);
    const same=stat=>stat.dev===before.dev&&stat.ino===before.ino&&stat.size===before.size&&stat.mtimeMs===before.mtimeMs&&stat.ctimeMs===before.ctimeMs;
    if(!active())throw new Error('오디오 분석 요청이 취소됐습니다.');
    if(!same(after)||!same(current))throw new Error('원본 오디오가 변경됐습니다. 미리보기를 다시 열어주세요.');
    return {item,bytes,info,revision:crypto.createHash('sha256').update(bytes).digest('hex')};
  }finally{await handle.close();}
}
async function inspectAudio(attachments,params,active=()=>true){
  if(!params||Object.keys(params).some(key=>key!=='id'))throw new Error('편집할 오디오 ID만 지정해주세요.');
  const value=await readWave(attachments,params.id,active),{channels,sampleRate,bitsPerSample,validBitsPerSample,channelMask,extended,floating,frames,duration}=value.info;
  const peaks=Array(Math.min(256,frames)).fill(0),stride=bitsPerSample/8,scale=floating?1:2**(bitsPerSample-1);
  for(let bin=0;bin<peaks.length;bin++){
    if(!active())throw new Error('오디오 분석 요청이 취소됐습니다.');
    const start=Math.floor(bin*frames/peaks.length),end=Math.floor((bin+1)*frames/peaks.length);
    let peak=0;
    for(let frame=start;frame<end;frame++){
      const position=value.info.dataStart+frame*value.info.blockAlign;
      for(let channel=0;channel<channels;channel++){
        const offset=position+channel*stride,sample=floating?value.bytes.readFloatLE(offset):stride===1?value.bytes[offset]-128:value.bytes.readIntLE(offset,stride);
        peak=Math.max(peak,Math.abs(sample)/scale);
      }
      if(frame%32768===0){await new Promise(resolve=>setImmediate(resolve));if(!active())throw new Error('오디오 분석 요청이 취소됐습니다.');}
    }
    peaks[bin]=peak;
  }
  return {revision:value.revision,channels,sampleRate,bitsPerSample,validBitsPerSample,channelMask,extended,floating,frames,duration,peaks};
}
async function audioTargetState(filename){
  try{const value=await fs.promises.lstat(filename);if(!value.isFile()||value.isSymbolicLink())throw new Error('일반 파일이거나 비어 있는 저장 경로를 선택해주세요.');return [value.dev,value.ino,value.size,value.mtimeMs,value.ctimeMs];}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
async function writeAudioCopy(filename,bytes,{active=()=>true,sourcePath,expectedTarget}={}){
  const temporary=path.join(path.dirname(filename),'.'+path.basename(filename)+'.'+crypto.randomUUID()+'.tmp');
  let handle=null,created=false,installed=false,cleanupPending=false;
  const check=()=>{if(!active())throw new Error('오디오 사본 저장 준비가 취소됐습니다.');};
  try{
    check();handle=await fs.promises.open(temporary,'wx',0o600);created=true;
    for(let offset=0;offset<bytes.length;){check();const result=await handle.write(bytes,offset,Math.min(256*1024,bytes.length-offset),offset);if(!result.bytesWritten)throw new Error('오디오 임시 파일 쓰기를 완료하지 못했습니다.');offset+=result.bytesWritten;}
    await handle.sync();await handle.close();handle=null;check();
    if(sourcePath&&sameFile(sourcePath,filename))throw new Error('원본과 다른 저장 위치를 선택해주세요.');
    const current=await audioTargetState(filename);check();
    if(JSON.stringify(current)!==JSON.stringify(expectedTarget))throw new Error('저장 준비 중 대상 파일이 변경됐습니다. 기존 파일은 교체하지 않았습니다.');
    if(expectedTarget===null)await fs.promises.link(temporary,filename);else await fs.promises.rename(temporary,filename);
    installed=true;
  }finally{
    try{if(handle)await handle.close();}finally{if(created)try{await fs.promises.unlink(temporary);}catch(error){if(error.code!=='ENOENT'){if(installed)cleanupPending=true;else throw new Error('오디오 임시 파일 정리를 완료하지 못했습니다. 저장 폴더를 확인해주세요.');}}}
  }
  return {cleanupPending};
}
async function exportAudio({attachments,showSaveDialog,writeFile},params,active=()=>true){
  if(!params||Object.keys(params).some(key=>!['id','revision','startFrame','endFrame','gain','fadeInFrames','fadeOutFrames'].includes(key))||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision)||!Number.isSafeInteger(params.startFrame)||!Number.isSafeInteger(params.endFrame)||params.startFrame<0||params.endFrame<=params.startFrame)throw new Error('오디오 원본 버전과 시작·끝 샘플을 확인해주세요.');
  const frames=params.endFrame-params.startFrame,gain=params.gain===undefined?1:params.gain,fadeInFrames=params.fadeInFrames===undefined?0:params.fadeInFrames,fadeOutFrames=params.fadeOutFrames===undefined?0:params.fadeOutFrames;
  if(typeof gain!=='number'||!Number.isFinite(gain)||gain<0||gain>1||!Number.isSafeInteger(fadeInFrames)||!Number.isSafeInteger(fadeOutFrames)||fadeInFrames<0||fadeOutFrames<0||fadeInFrames+fadeOutFrames>frames)throw new Error('볼륨은 0~100%, 페이드 합계는 선택 구간 길이 이내로 지정해주세요.');
  const check=()=>{if(!active())throw new Error('오디오 사본 저장 준비가 취소됐습니다.');};check();
  let value=await readWave(attachments,params.id,active);check();
  if(value.revision!==params.revision||params.endFrame>value.info.frames)throw new Error('원본 오디오나 선택 구간이 바뀌었습니다. 미리보기를 다시 열어주세요.');
  const name=path.parse(path.basename(value.item.name)).name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'audio';
  value=null;
  const destination=await showSaveDialog({title:'오디오 선택 구간 사본 저장',defaultPath:name+'-구간.wav',filters:[{name:'WAV 오디오',extensions:['wav']}]});
  check();
  if(destination.canceled||!destination.filePath)return {saved:false};
  const expectedTarget=await audioTargetState(destination.filePath);check();
  value=await readWave(attachments,params.id,active);check();
  if(value.revision!==params.revision||params.endFrame>value.info.frames)throw new Error('저장 위치 선택 중 원본 오디오가 바뀌었습니다. 기존 파일은 저장하지 않습니다.');
  if(sameFile(value.item.path,destination.filePath))throw new Error('원본과 다른 저장 위치를 선택해주세요.');
  const {info,bytes}=value,length=(params.endFrame-params.startFrame)*info.blockAlign,dataHeader=20+info.formatSize+(info.floating?12:0),output=Buffer.alloc(dataHeader+8+length+(length%2));
  output.write('RIFF',0);output.writeUInt32LE(output.length-8,4);output.write('WAVEfmt ',8);output.writeUInt32LE(info.formatSize,16);bytes.copy(output,20,info.formatStart,info.formatStart+info.formatSize);output.write('data',dataHeader);output.writeUInt32LE(length,dataHeader+4);
  if(info.floating){output.write('fact',dataHeader-12);output.writeUInt32LE(4,dataHeader-8);output.writeUInt32LE(frames,dataHeader-4);}
  bytes.copy(output,dataHeader+8,info.dataStart+params.startFrame*info.blockAlign,info.dataStart+params.endFrame*info.blockAlign);
  if(gain!==1||fadeInFrames||fadeOutFrames){
    const stride=info.bitsPerSample/8,quantum=2**(info.bitsPerSample-info.validBitsPerSample),scale=2**(info.bitsPerSample-1);
    for(let frame=0;frame<frames;frame++){
      const factor=gainAt(frame,frames,gain,fadeInFrames,fadeOutFrames);
      for(let channel=0;channel<info.channels;channel++){
        const offset=dataHeader+8+frame*info.blockAlign+channel*stride;
        if(info.floating){output.writeFloatLE(output.readFloatLE(offset)*factor,offset);continue;}
        const sample=stride===1?output[offset]-128:output.readIntLE(offset,stride);
        const adjusted=Math.max(-scale,Math.min(scale-quantum,Math.round(sample*factor/quantum)*quantum));
        if(stride===1)output[offset]=adjusted+128;else output.writeIntLE(adjusted,offset,stride);
      }
      if(frame%32768===0){await new Promise(resolve=>setImmediate(resolve));check();}
    }
  }
  check();const written=await writeFile(destination.filePath,output,{active,sourcePath:value.item.path,expectedTarget});
  return {saved:true,cleanupPending:written?.cleanupPending===true,startFrame:params.startFrame,endFrame:params.endFrame,sampleRate:info.sampleRate};
}
class AudioAnalysis{
  constructor(){this.jobs=new Map();this.receipts=new Map();this.tail=Promise.resolve();this.closed=false;}
  remember(owner,id,fingerprint,result,error){
    if(this.closed||owner.isDestroyed())return;
    let cache=this.receipts.get(owner.id);
    if(!cache){cache={owner,items:new Map()};cache.cleanup=()=>{if(this.receipts.get(owner.id)===cache)this.receipts.delete(owner.id);};this.receipts.set(owner.id,cache);owner.once('destroyed',cache.cleanup);}
    cache.items.set(id,{fingerprint,...(error===undefined?{result:{...result}}:{error:String(error?.message||'오디오 저장 결과를 확인하지 못했습니다.')})});
    while(cache.items.size>64)cache.items.delete(cache.items.keys().next().value);
  }
  download(owner,services,params){
    if(this.closed||owner.isDestroyed())return Promise.reject(new Error('오디오 저장 창이 닫혔습니다.'));
    const id=params?.analysisId;
    if(typeof id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))return Promise.reject(new Error('오디오 저장 요청의 식별자를 확인해주세요.'));
    const payload={...params};delete payload.analysisId;
    const fingerprint=JSON.stringify(Object.keys(payload).sort().map(key=>[key,payload[key]])),previous=this.jobs.get(owner.id);
    const receipt=this.receipts.get(owner.id)?.items.get(id);
    if(receipt){if(receipt.fingerprint!==fingerprint)return Promise.reject(new Error('완료한 오디오 저장 요청의 내용을 바꿀 수 없습니다.'));return receipt.error!==undefined?Promise.reject(new Error(receipt.error)):Promise.resolve({...receipt.result});}
    if(previous?.id===id){if(previous.kind!=='download'||previous.fingerprint!==fingerprint)return Promise.reject(new Error('같은 오디오 요청의 작업이나 내용을 바꿀 수 없습니다.'));return previous.promise;}
    if(previous?.kind==='download')return Promise.reject(new Error('이전 오디오 저장 작업의 종료를 기다려주세요.'));
    if(previous){previous.cancelled=true;previous.owner.removeListener('destroyed',previous.cancel);}
    const job={owner,id,kind:'download',fingerprint,cancelled:false};job.cancel=()=>{job.cancelled=true;};this.jobs.set(owner.id,job);owner.once('destroyed',job.cancel);
    const active=()=>!this.closed&&!job.cancelled&&!owner.isDestroyed()&&this.jobs.get(owner.id)===job;
    const result=this.tail.catch(()=>{}).then(()=>{if(!active())throw new Error('오디오 저장 요청이 취소됐습니다.');return exportAudio(services,payload,active);}).then(value=>{this.remember(owner,id,fingerprint,value);return value;},error=>{this.remember(owner,id,fingerprint,undefined,error);throw error;}).finally(()=>{owner.removeListener('destroyed',job.cancel);if(this.jobs.get(owner.id)===job)this.jobs.delete(owner.id);});
    job.promise=result;this.tail=result.then(()=>{},()=>{});return result;
  }
  inspect(owner,attachments,params){
    if(this.receipts.get(owner.id)?.items.has(params?.analysisId))return Promise.reject(new Error('저장에 사용한 오디오 요청 식별자를 분석에 재사용할 수 없습니다.'));
    if(this.jobs.get(owner.id)?.kind==='download')return Promise.reject(new Error('이전 오디오 저장 작업의 종료를 기다려주세요.'));
    if(this.closed||owner.isDestroyed())return Promise.reject(new Error('오디오 분석 창이 닫혔습니다.'));
    if(!params||Object.keys(params).some(key=>!['id','analysisId'].includes(key))||typeof params.id!=='string'||!params.id||params.id.length>512||typeof params.analysisId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(params.analysisId))return Promise.reject(new Error('오디오 분석 요청의 식별자를 확인해주세요.'));
    const previous=this.jobs.get(owner.id);if(previous?.id===params.analysisId){if(previous.sourceId!==params.id)return Promise.reject(new Error('같은 오디오 분석 식별자의 원본을 변경할 수 없습니다.'));return previous.promise;}if(previous){previous.cancelled=true;previous.owner.removeListener('destroyed',previous.cancel);}
    const job={owner,id:params.analysisId,sourceId:params.id,cancelled:false};job.cancel=()=>{job.cancelled=true;};this.jobs.set(owner.id,job);owner.once('destroyed',job.cancel);
    const active=()=>!this.closed&&!job.cancelled&&!owner.isDestroyed()&&this.jobs.get(owner.id)===job;
    const result=this.tail.catch(()=>{}).then(async()=>{if(!active())throw new Error('오디오 분석 요청이 취소됐습니다.');const value=await inspectAudio(attachments,{id:params.id},active);if(!active())throw new Error('오디오 분석 요청이 취소됐습니다.');return value;}).finally(()=>{owner.removeListener('destroyed',job.cancel);if(this.jobs.get(owner.id)===job)this.jobs.delete(owner.id);});
    job.promise=result;this.tail=result.then(()=>{},()=>{});return result;
  }
  cancel(owner,id){if(typeof id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))throw new Error('취소할 오디오 분석 식별자를 확인해주세요.');const job=this.jobs.get(owner.id),matched=!!job&&job.id===id;if(matched)job.cancelled=true;return {cancelRequested:matched};}
  close(){this.closed=true;for(const job of this.jobs.values())job.cancelled=true;for(const cache of this.receipts.values())cache.owner.removeListener('destroyed',cache.cleanup);this.receipts.clear();}
}
module.exports={AudioAnalysis,inspectAudio,exportAudio,readWave,writeAudioCopy};
