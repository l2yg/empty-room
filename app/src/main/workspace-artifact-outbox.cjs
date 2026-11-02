const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {withLocalStoreLock}=require('./local-store-lock.cjs');

class WorkspaceArtifactOutbox {
  constructor(app){this.directory=path.join(app.getPath('userData'),'artifact-recovery');this.writes=Promise.resolve();}
  key(id){if(typeof id!=='string'||!id||id.length>240)throw new Error('복구 실행 기록 ID를 확인해주세요.');return crypto.createHash('sha256').update(id).digest('hex');}
  validate(item){
    this.key(item?.id);
    if(!['conversationId','senderId'].every(key=>typeof item[key]==='string'&&item[key]&&item[key].length<=240)||!Array.isArray(item.files)||!item.files.length||item.files.length>1000||item.files.some(file=>typeof file?.id!=='string'||file.id.length>300||!file.attachment||typeof file.attachment.id!=='string'||file.attachment.id.length>512)||new Set(item.files.map(file=>file.id)).size!==item.files.length)throw new Error('산출물 복구 정보의 연결·개수 한도를 확인해주세요.');
  }
  async read(id){const file=path.join(this.directory,this.key(id)+'.json'),stat=await fs.promises.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8*1024*1024)throw new Error('복구 기록의 파일 형식/한도를 확인해주세요.');const item=JSON.parse(await fs.promises.readFile(file,'utf8'));this.validate(item);if(item.id!==id)throw new Error('복구 기록의 ID가 다릅니다.');return item;}
  change(action){const task=this.writes.then(()=>withLocalStoreLock(path.join(this.directory,'catalog'),action));this.writes=task.catch(()=>{});return task;}
  async fingerprint(attachment,budget={remaining:64*1024*1024,deadline:performance.now()+30000}){
    if(performance.now()>budget.deadline)throw new Error('파일 해시 수집의 대기 한도를 넘었습니다.');
    if(typeof attachment?.path!=='string'||!path.isAbsolute(attachment.path))throw new Error('등록 파일 경로를 확인할 수 없습니다.');
    const before=await fs.promises.lstat(attachment.path);
    if(!before.isFile()||before.isSymbolicLink()||before.size>64*1024*1024||before.size>budget.remaining||before.size!==attachment.size)throw new Error('파일 해시의 크기/수집 한도 또는 등록 크기를 확인해주세요.');
    const handle=await fs.promises.open(attachment.path,'r');let fingerprint;
    try{
      const opened=await handle.stat();
      if(opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size||opened.mtimeMs!==before.mtimeMs||opened.ctimeMs!==before.ctimeMs)throw new Error('파일 해시를 준비하는 동안 원본이 교체됐습니다.');
      const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536);let size=0;
      while(true){
        if(performance.now()>budget.deadline)throw new Error('파일 해시 수집의 대기 한도를 넘었습니다.');
        const result=await handle.read(buffer,0,buffer.length,size);if(!result.bytesRead)break;
        size+=result.bytesRead;budget.remaining-=result.bytesRead;
        if(size>opened.size||budget.remaining<0)throw new Error('파일 크기가 변경됐거나 해시 수집 한도를 넘었습니다.');
        hash.update(buffer.subarray(0,result.bytesRead));
      }
      const after=await handle.stat();
      if(size!==opened.size||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||after.ctimeMs!==opened.ctimeMs)throw new Error('해시를 읽는 동안 파일이 변경됐습니다.');
      fingerprint={sha256:hash.digest('hex'),size};
    }finally{await handle.close();}
    if(performance.now()>budget.deadline)throw new Error('파일 해시 수집의 대기 한도를 넘었습니다.');
    const current=await fs.promises.lstat(attachment.path);
    if(performance.now()>budget.deadline)throw new Error('파일 해시 수집의 대기 한도를 넘었습니다.');
    if(!current.isFile()||current.isSymbolicLink()||['dev','ino','size','mtimeMs','ctimeMs'].some(key=>current[key]!==before[key]))throw new Error('해시 수집을 마치는 동안 원본 파일 경로가 변경됐습니다.');
    return fingerprint;
  }
  async verify(file,fingerprint,allowUnverified=false){
    if(fingerprint===undefined||fingerprint?.unverified===true&&!Object.hasOwn(fingerprint,'sha256')){if(allowUnverified)return;throw new Error('캡처 당시 해시가 없어 최초 파일과 대조할 수 없습니다.');}
    if(!fingerprint||typeof fingerprint!=='object'||Array.isArray(fingerprint))throw new Error('보관된 파일 해시 정보가 손상됐습니다.');
    if(typeof fingerprint.sha256!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint.sha256)||!Number.isSafeInteger(fingerprint.size)||fingerprint.size<0)throw new Error('보관된 파일 해시 형식이 손상됐습니다.');
    const current=await this.fingerprint(file.attachment);
    if(current.sha256!==fingerprint.sha256||current.size!==fingerprint.size)throw new Error('최초 보관 이후 파일 내용이 변경됐습니다. 원래 파일로 자동 간주하지 않습니다.');
  }
  async prepare(packet){
    if(!packet.files.length)return null;this.validate(packet);const payload=JSON.stringify(packet);if(Buffer.byteLength(payload)>8*1024*1024)throw new Error('산출물 복구 기록은 8MiB까지 보관합니다.');
    return this.change(async()=>{
      let existing;try{existing=await this.read(packet.id);}catch(error){if(error.code!=='ENOENT')throw error;}
      if(existing){const {createdAt,fingerprints,...stored}=existing;if(JSON.stringify(stored)!==payload)throw new Error('기존 산출물 복구 기록을 다른 첨부로 교체할 수 없습니다.');return packet.id;}
      const names=(await fs.promises.readdir(this.directory)).filter(name=>/^[a-f0-9]{64}\.json$/.test(name));let total=0;
      for(const name of names)total+=(await fs.promises.lstat(path.join(this.directory,name))).size;
      if(names.length>=128||total+Buffer.byteLength(payload)>64*1024*1024)throw new Error('보관 대기 복구 기록 한도에 도달했습니다. 복구 목록을 정리해주세요.');
      const fingerprints=Object.create(null),budget={remaining:256*1024*1024,deadline:performance.now()+30000};
      for(const file of packet.files){try{fingerprints[file.id]=await this.fingerprint(file.attachment,budget);}catch{fingerprints[file.id]={unverified:true};}}
      const text=JSON.stringify({...packet,fingerprints,createdAt:Date.now()});
      if(Buffer.byteLength(text)>8*1024*1024||total+Buffer.byteLength(text)>64*1024*1024)throw new Error('해시를 포함한 복구 기록의 보관 크기 한도를 넘었습니다.');
      const target=path.join(this.directory,this.key(packet.id)+'.json'),temporary=target+'.'+crypto.randomUUID()+'.tmp';
      try{await fs.promises.writeFile(temporary,text,{encoding:'utf8',flag:'wx',mode:0o600});await fs.promises.rename(temporary,target);}finally{try{await fs.promises.unlink(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}}
      return packet.id;
    });
  }
  async complete(id){return this.change(async()=>{try{await fs.promises.unlink(path.join(this.directory,this.key(id)+'.json'));}catch(error){if(error.code!=='ENOENT')throw error;}});}
  async list(){
    await this.writes;let names;
    try{names=(await fs.promises.readdir(this.directory)).filter(name=>/^[a-f0-9]{64}\.json$/.test(name));}catch(error){if(error.code==='ENOENT')return [];throw error;}
    if(names.length>128)throw new Error('산출물 복구 목록 한도를 확인해주세요.');
    const result=[];let bytes=0;
    for(const name of names){
      const file=path.join(this.directory,name),stat=await fs.promises.lstat(file);bytes+=stat.size;
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8*1024*1024||bytes>64*1024*1024)throw new Error('산출물 복구 기록의 파일 형식/한도를 확인하지 못했습니다. 기존 파일은 유지합니다.');
      const item=JSON.parse(await fs.promises.readFile(file,'utf8'));this.validate(item);
      if(this.key(item.id)+'.json'!==name||!Number.isFinite(item.createdAt)||item.createdAt<0)throw new Error('산출물 복구 파일의 연결/시각을 확인해주세요.');
      result.push({id:item.id,conversationId:item.conversationId,senderId:item.senderId,count:item.files.length,unverifiedCount:item.files.filter(file=>!item.fingerprints?.[file.id]?.sha256).length,createdAt:item.createdAt});
    }
    return result.sort((a,b)=>b.createdAt-a.createdAt);
  }
}
module.exports={WorkspaceArtifactOutbox};
