const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {Terminal}=require('@xterm/headless');

const validId=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
function record(folder,id){
  if(!validId(id))throw new Error('이전 CLI 기록을 확인해주세요.');
  const file=path.join(folder,id+'.json');let descriptor;
  try{
    const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.size>32*1024*1024)throw new Error();
    descriptor=fs.openSync(file,'r');const opened=fs.fstatSync(descriptor);
    if(before.dev!==opened.dev||before.ino!==opened.ino||opened.size>32*1024*1024)throw new Error();
    const bytes=Buffer.alloc(opened.size+1);let length=0,count;
    while(length<bytes.length&&(count=fs.readSync(descriptor,bytes,length,bytes.length-length,null))>0)length+=count;
    const after=fs.fstatSync(descriptor);if(length!==opened.size||opened.size!==after.size||opened.mtimeMs!==after.mtimeMs)throw new Error();
    const raw=bytes.subarray(0,length),item=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    if(item.version!==1||item.id!==id||typeof item.name!=='string'||typeof item.provider!=='string'||typeof item.cwd!=='string'||typeof item.snapshot!=='string'||Buffer.byteLength(item.snapshot)>16*1024*1024||!Number.isInteger(item.cols)||item.cols<2||item.cols>500||!Number.isInteger(item.rows)||item.rows<1||item.rows>300)throw new Error();
    return {item,revision:crypto.createHash('sha256').update(raw).digest('hex')};
  }catch{throw new Error('저장된 CLI 화면을 읽지 못했습니다. 파일 변경·형식·32MiB 파일/16MiB 화면 한도를 확인해주세요. 원본은 유지됩니다.');}
  finally{if(descriptor!==undefined)fs.closeSync(descriptor);}
}
async function readJob({folder,action,params}){
  if(action==='list'){
    const after=params?.after??'';if(after!==''&&!validId(after))throw new Error('다음 기록 위치를 확인해주세요.');
    let names;try{names=fs.readdirSync(folder).filter(name=>name.endsWith('.json')&&validId(name.slice(0,-5))&&name.slice(0,-5)>after).sort();}catch(error){if(error.code==='ENOENT')return {items:[],nextAfter:null};throw new Error('CLI 기록 폴더를 읽지 못했습니다.');}
    const items=names.slice(0,20).map(name=>{const id=name.slice(0,-5);try{const {item,revision}=record(folder,id);return {id,revision,name:item.name.slice(0,200),provider:item.provider.slice(0,80),cwd:item.cwd.slice(0,1000),savedAt:Number.isFinite(item.lastActivityAt)?item.lastActivityAt:null};}catch(error){return {id,error:error.message};}});
    return {items,nextAfter:names.length>20?names[19].slice(0,-5):null};
  }
  if(action!=='read')throw new Error('지원하지 않는 기록 요청입니다.');
  const {item,revision}=record(folder,params?.id);
  if(revision!==params?.revision)throw new Error('CLI 화면 기록이 갱신됐습니다. 목록을 새로 읽고 다시 선택해주세요.');
  const terminal=new Terminal({cols:item.cols,rows:item.rows,scrollback:10000,allowProposedApi:true});
  try{
    await new Promise(resolve=>terminal.write(item.snapshot,resolve));
    const lines=[];let length=0,truncated=terminal.buffer.active.length>=10000+item.rows;
    for(let index=terminal.buffer.active.length-1;index>=0;index--){const text=terminal.buffer.active.getLine(index)?.translateToString(true)||'';if(length+text.length+1>200000){truncated=true;break;}lines.push(text);length+=text.length+1;}
    return {id:item.id,name:item.name.slice(0,200),text:lines.reverse().join('\n'),truncated,revision};
  }finally{terminal.dispose();}
}
if(!isMainThread)readJob(workerData).then(result=>parentPort.postMessage({result}),error=>parentPort.postMessage({error:error.message}));

class WorkspaceTerminalHistory{
  constructor(app){this.folder=path.join(app.getPath('userData'),'runtime','terminal-history');this.busy=false;}
  async request(action,params={}){
    if(this.busy)throw new Error('다른 CLI 기록을 읽는 중입니다.');
    if(!params||typeof params!=='object'||Array.isArray(params)||Object.keys(params).some(key=>!['id','revision','after'].includes(key)))throw new Error('CLI 기록 요청을 확인해주세요.');
    this.busy=true;let worker,timer;
    try{
      worker=new Worker(__filename,{workerData:{folder:this.folder,action,params},resourceLimits:{maxOldGenerationSizeMb:128}});
      return await new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(new Error('CLI 기록 읽기 시간이 초과됐습니다. 원본은 유지됩니다.')),15000);
        worker.once('message',message=>message.error?reject(new Error(message.error)):resolve(message.result));
        worker.once('error',()=>reject(new Error('CLI 기록을 처리하지 못했습니다. 원본은 유지됩니다.')));
        worker.once('exit',()=>reject(new Error('CLI 기록 처리가 종료됐습니다. 원본은 유지됩니다.')));
      });
    }finally{clearTimeout(timer);try{if(worker)await worker.terminate();}finally{this.busy=false;}}
  }
}
module.exports={WorkspaceTerminalHistory};
