const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {withLocalStoreLock}=require('./local-store-lock.cjs');

const header='# empty-room-command-rules-v1';
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
function validateRules(values){
  if(!Array.isArray(values)||values.length>100)throw new Error('명령 규칙은 최대 100개 저장할 수 있습니다.');
  const ids=new Set();
  return values.map(item=>{
    if(!item||Object.keys(item).some(key=>!['id','pattern','decision','justification'].includes(key))||typeof item.id!=='string'||!/^[a-f0-9-]{36}$/i.test(item.id)||ids.has(item.id)||!['allow','prompt','forbidden'].includes(item.decision)||!Array.isArray(item.pattern)||!item.pattern.length||item.pattern.length>20||item.pattern.some(value=>typeof value!=='string'||!value||value.length>300||/[\0\r\n]/.test(value))||typeof item.justification!=='string'||item.justification.length>1000||/[\0\r\n]/.test(item.justification))throw new Error('명령 접두어·결정·이유를 확인해주세요. 접두어는 인수별 문자열을 최대 20개 지정합니다.');
    ids.add(item.id);return {id:item.id,pattern:item.pattern,decision:item.decision,justification:item.justification};
  });
}
function serialize(rules){
  return header+'\n# metadata: '+Buffer.from(JSON.stringify(rules)).toString('base64')+'\n'+rules.map(item=>'prefix_rule(pattern = '+JSON.stringify(item.pattern)+', decision = '+JSON.stringify(item.decision)+(item.justification?', justification = '+JSON.stringify(item.justification):'')+')').join('\n')+'\n';
}
class WorkspaceCommandRules{
  constructor(app){
    const home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
    if(!path.isAbsolute(home))throw new Error('Codex 설정 경로는 절대 경로여야 합니다.');
    this.folder=path.join(home,'rules');this.file=path.join(this.folder,'empty-room.rules');
    this.auditFile=path.join(app.getPath('userData'),'workspace-command-rules-audit.json');
  }
  history(){
    try{
      const raw=this.read(this.auditFile),items=JSON.parse(raw);
      if(!Array.isArray(items)||items.length>200||items.some(item=>!item||Object.keys(item).some(key=>!['id','at','status','count','revision'].includes(key))||typeof item.id!=='string'||!Number.isFinite(item.at)||!['pending','saved','unknown'].includes(item.status)||!Number.isInteger(item.count)||item.count<0||item.count>100||typeof item.revision!=='string'||!/^[a-f0-9]{64}$/.test(item.revision)))throw new Error();
      return items;
    }catch(error){if(error.code==='ENOENT')return [];throw new Error('규칙 변경 기록을 읽지 못했습니다. 기존 기록은 덮어쓰지 않습니다.');}
  }
  record(prepared,status,id=crypto.randomUUID()){
    return withLocalStoreLock(this.auditFile,()=>this.recordLocked(prepared,status,id));
  }
  recordLocked(prepared,status,id){
    const items=this.history().filter(item=>item.id!==id),temporary=this.auditFile+'.'+crypto.randomUUID()+'.tmp';
    items.push({id,at:Date.now(),status,count:prepared.rules.length,revision:prepared.revision});
    fs.mkdirSync(path.dirname(this.auditFile),{recursive:true});
    try{fs.writeFileSync(temporary,JSON.stringify(items.slice(-200)),{encoding:'utf8',flag:'wx',mode:0o600});fs.renameSync(temporary,this.auditFile);}
    finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}return id;
  }
  read(file){
    let descriptor;
    try{
      const stat=fs.lstatSync(file);if(stat.isSymbolicLink()||!stat.isFile()||stat.size>128*1024)throw new Error();
      descriptor=fs.openSync(file,'r');const opened=fs.fstatSync(descriptor);
      if(opened.dev!==stat.dev||opened.ino!==stat.ino||opened.size>128*1024)throw new Error();
      const bytes=Buffer.alloc(128*1024+1);let size=0,count;
      while(size<bytes.length&&(count=fs.readSync(descriptor,bytes,size,bytes.length-size,null))>0)size+=count;
      if(size>128*1024)throw new Error();
      return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,size));
    }finally{if(descriptor!==undefined)fs.closeSync(descriptor);}
  }
  managed(){
    let raw;try{raw=this.read(this.file);}catch(error){if(error.code==='ENOENT')return {rules:[],revision:digest(''),exists:false};throw new Error('앱 명령 규칙 파일을 안전하게 읽지 못했습니다. 기존 파일은 덮어쓰지 않습니다.');}
    try{
      const normalized=raw.replaceAll('\r\n','\n'),line=normalized.split('\n')[1];
      if(!normalized.startsWith(header+'\n')||!line?.startsWith('# metadata: '))throw new Error();
      const rules=validateRules(JSON.parse(Buffer.from(line.slice(12),'base64').toString('utf8')));
      if(serialize(rules)!==normalized)throw new Error();
      return {rules,revision:digest(raw),exists:true,eol:raw.includes('\r\n')?'\r\n':'\n'};
    }catch{throw new Error('앱 명령 규칙이 외부에서 변경됐거나 지원하지 않는 형식입니다. 기존 원문을 검토하고 별도로 정리해주세요.');}
  }
  list(){
    let managed=null,error='';try{managed=this.managed();}catch(reason){error=reason.message;}
    let names=[];try{names=fs.readdirSync(this.folder).filter(name=>name.endsWith('.rules')).sort();}catch(reason){if(reason.code!=='ENOENT')throw new Error('사용자 명령 규칙 목록을 읽지 못했습니다.');}
    const files=names.slice(0,50).map(name=>{try{return {name,text:this.read(path.join(this.folder,name))};}catch{return {name,error:'일반 UTF-8 파일이 아니거나 읽기 한도 128KiB를 넘었습니다.'};}});
    return {managed,error,files,truncated:names.length>50};
  }
  prepare(params){
    if(!params||Object.keys(params).some(key=>!['rules','revision'].includes(key))||typeof params.revision!=='string'||!/^[a-f0-9]{64}$/.test(params.revision))throw new Error('저장할 명령 규칙을 확인해주세요.');
    const rules=validateRules(params.rules),text=serialize(rules);if(Buffer.byteLength(text)>128*1024)throw new Error('명령 규칙 파일의 128KiB 한도를 넘었습니다.');
    return {rules,revision:params.revision};
  }
  save(prepared){return withLocalStoreLock(this.file,()=>this.saveLocked(prepared));}
  async saveLocked(prepared){
    const current=this.managed();if(current.revision!==prepared.revision)throw new Error('명령 규칙이 변경됐습니다. 작성 내용을 보존한 뒤 목록을 다시 확인해주세요.');
    const text=serialize(prepared.rules).replaceAll('\n',current.eol||'\n');
    if(Buffer.byteLength(text)>128*1024)throw new Error('기존 줄바꿈을 유지하면 규칙 파일의 128KiB 한도를 넘습니다. 규칙을 줄여주세요.');
    const auditId=await this.record(prepared,'pending');
    fs.mkdirSync(this.folder,{recursive:true});
    const temporary=this.file+'.'+crypto.randomUUID()+'.tmp';
    try{
      fs.writeFileSync(temporary,text,{encoding:'utf8',flag:'wx',mode:0o600});
      if(this.managed().revision!==prepared.revision)throw new Error('저장 중 명령 규칙이 변경됐습니다.');
      if(current.exists)fs.renameSync(temporary,this.file);
      else fs.linkSync(temporary,this.file);
      try{await this.record({...prepared,revision:digest(text)},'saved',auditId);return {saved:true,restartRequired:true,auditSaved:true};}
      catch{return {saved:true,restartRequired:true,auditSaved:false};}
    }catch{try{await this.record(prepared,'unknown',auditId);}catch{}throw new Error('명령 규칙 저장 결과를 확인하지 못했습니다. 중복 저장 전에 목록을 다시 확인해주세요.');}
    finally{try{fs.unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT')throw new Error('임시 규칙 파일 정리 결과를 확인하지 못했습니다. 목록을 다시 확인해주세요.');}}
  }
}
module.exports={WorkspaceCommandRules};
