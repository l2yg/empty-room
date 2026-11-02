const crypto=require('node:crypto');
const path=require('node:path');
const {readWave}=require('./workspace-audio-trim.cjs');

class WorkspaceSpeechWav{
  constructor(){this.sessions=new Map();this.selecting=null;this.closed=false;}
  async select(owner,showOpenDialog){
    if(this.closed||owner.isDestroyed())throw new Error('음성 파일 선택 창이 닫혔습니다.');
    if(this.selecting)throw new Error('진행 중인 음성 파일 선택을 먼저 마쳐주세요.');
    if(!this.sessions.has(owner.id)&&this.sessions.size>=4)throw new Error('긴 WAV 파일은 최대 4개 창에서 선택할 수 있습니다. 다른 창의 음성 파일을 먼저 닫아주세요.');
    const request={owner};this.selecting=request;
    const active=()=>!this.closed&&!owner.isDestroyed()&&this.selecting===request;
    try{
      const choice=await showOpenDialog({title:'긴 WAV 선택',properties:['openFile'],filters:[{name:'정수 PCM/32비트 부동소수점 WAV',extensions:['wav']}]});
      if(!active())throw new Error('음성 파일 선택이 만료됐습니다.');
      if(choice.canceled||!choice.filePaths?.length)return {selected:false};
      if(choice.filePaths.length!==1)throw new Error('음성 파일 하나만 선택해주세요.');
      const filename=choice.filePaths[0],value=await readWave({get:()=>({path:filename,name:path.basename(filename)})},'selected-wave',active),info=value.info;
      if(!active())throw new Error('음성 파일 선택이 만료됐습니다.');
      if(info.duration>3600)throw new Error('긴 WAV 전사는 최대 64MiB·1시간을 지원합니다.');
      const previous=this.sessions.get(owner.id);if(previous)owner.removeListener('destroyed',previous.cleanup);
      const session={token:crypto.randomUUID(),value,owner};session.cleanup=()=>{if(this.sessions.get(owner.id)===session)this.sessions.delete(owner.id);};this.sessions.set(owner.id,session);owner.once('destroyed',session.cleanup);
      return {selected:true,token:session.token,name:path.basename(filename),fingerprint:value.revision,duration:info.duration,frames:info.frames,channels:info.channels,sampleRate:info.sampleRate,bitsPerSample:info.bitsPerSample,floating:info.floating};
    }finally{if(this.selecting===request)this.selecting=null;}
  }
  segment(owner,params){
    if(!params||Object.keys(params).some(key=>!['token','index'].includes(key))||typeof params.token!=='string'||!Number.isSafeInteger(params.index)||params.index<0)throw new Error('전사할 WAV 선택과 구간을 확인해주세요.');
    const session=this.sessions.get(owner.id);
    if(this.closed||owner.isDestroyed()||!session||session.token!==params.token)throw new Error('선택한 WAV가 만료됐습니다. 원본 파일을 다시 선택해주세요.');
    const {info,bytes}=session.value,start=params.index*120*info.sampleRate;
    if(!Number.isSafeInteger(start)||start>=info.frames)throw new Error('WAV 전사 구간이 원본 범위를 벗어납니다.');
    const frames=Math.min(120*info.sampleRate,info.frames-start),offset=info.dataStart+start*info.blockAlign,length=frames*info.blockAlign;
    if(info.channels===1&&info.sampleRate===16000&&info.bitsPerSample===16&&info.validBitsPerSample===16)return {bytes:new Uint8Array(bytes.subarray(offset,offset+length)),fingerprint:session.value.revision};
    const dataHeader=20+info.formatSize+(info.floating?12:0),output=Buffer.alloc(dataHeader+8+length+(length%2));
    output.write('RIFF',0);output.writeUInt32LE(output.length-8,4);output.write('WAVEfmt ',8);output.writeUInt32LE(info.formatSize,16);bytes.copy(output,20,info.formatStart,info.formatStart+info.formatSize);output.write('data',dataHeader);output.writeUInt32LE(length,dataHeader+4);bytes.copy(output,dataHeader+8,offset,offset+length);
    if(info.floating){output.write('fact',dataHeader-12);output.writeUInt32LE(4,dataHeader-8);output.writeUInt32LE(frames,dataHeader-4);}
    return {wave:new Uint8Array(output.buffer,output.byteOffset,output.byteLength),fingerprint:session.value.revision};
  }
  release(owner,token){const session=this.sessions.get(owner.id),matched=!!session&&session.token===token;if(matched){owner.removeListener('destroyed',session.cleanup);this.sessions.delete(owner.id);}return {released:matched};}
  close(){this.closed=true;for(const session of this.sessions.values())session.owner.removeListener('destroyed',session.cleanup);this.sessions.clear();}
}
module.exports={WorkspaceSpeechWav};
