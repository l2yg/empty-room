const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const net=require('node:net');

async function windowsLock(file,action,recovery=false){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const canonical=fs.realpathSync(path.dirname(file)).toLowerCase()+'\\'+path.basename(file).toLowerCase();
  const name='\\\\.\\pipe\\empty-room-vault-'+crypto.createHash('sha256').update(canonical).digest('hex');
  const server=net.createServer(socket=>{socket.on('error',()=>{});socket.destroy();});
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen({path:name,exclusive:true},resolve);});
  }catch{
    server.close(()=>{});
    throw new Error('다른 앱이 저장소를 변경 중이거나 변경 잠금을 얻지 못했습니다. 잠시 뒤 다시 시도하세요.');
  }
  try{
    if(!recovery&&fs.existsSync(file+'.lock'))throw new Error('이전 방식의 저장소 잠금이 남아 있습니다. 이전 앱이 종료됐는지 확인해주세요. 기존 잠금은 자동 삭제하지 않습니다.');
    return await action();
  }finally{
    await new Promise((resolve,reject)=>server.close(error=>error?reject(new Error('저장소 잠금 해제 결과를 확인하지 못했습니다. 변경 결과를 확인한 뒤 다시 시도하세요.')):resolve()));
  }
}
async function fileLock(file,action){
  const lock=file+'.lock';let descriptor;
  try{
    fs.mkdirSync(path.dirname(file),{recursive:true});descriptor=fs.openSync(lock,'wx',0o600);
  }catch(error){
    if(error.code==='EEXIST')throw new Error('다른 앱이 저장소를 변경 중입니다. 비정상 종료 후 남은 잠금은 자동 삭제하지 않습니다.');
    throw new Error('저장소 변경 잠금을 얻지 못했습니다. 저장 위치의 권한을 확인해주세요.');
  }
  try{
    if(fs.existsSync(file+'.lock.recovery'))throw new Error('저장소 잠금 복구가 진행 중입니다. 완료 후 다시 시도해주세요.');
    fs.writeFileSync(descriptor,JSON.stringify({version:1,pid:process.pid,createdAt:Date.now(),token:crypto.randomUUID()}));
    fs.fsyncSync(descriptor);
    return await action();
  }
  finally{try{fs.closeSync(descriptor);}finally{fs.unlinkSync(lock);}}
}
function withLocalStoreLock(file,action){return process.platform==='win32'?windowsLock(file,action):fileLock(file,action);}
// Recovery never removes a lock based on its age. A live or inaccessible PID
// keeps the store locked; old empty locks require an explicit operator decision.
function inspectLocalStoreLock(file,suffix='.lock'){
  if(!['.lock','.lock.recovery'].includes(suffix))throw new Error('지원하지 않는 잠금입니다.');
  const lock=file+suffix;let stat;
  try{stat=fs.lstatSync(lock);}catch(error){if(error.code==='ENOENT')return null;throw error;}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)throw new Error('저장소 잠금 형식을 확인할 수 없어 복구하지 않습니다.');
  const body=fs.readFileSync(lock);
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify([stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs])).update(body).digest('hex');
  let owner=null;try{owner=JSON.parse(body.toString('utf8'));}catch{}
  if(owner?.version===1&&Number.isSafeInteger(owner.pid)&&owner.pid>0){
    try{process.kill(owner.pid,0);throw new Error('잠금을 가진 프로세스가 실행 중입니다. 종료한 뒤 다시 확인해주세요.');}
    catch(error){if(error.code!=='ESRCH')throw new Error('잠금 소유 프로세스의 종료를 확인할 수 없어 복구하지 않습니다.');}
  }
  return {fingerprint,legacy:!owner?.token};
}
function recoverLocalStoreLockLocked(file,expectedFingerprint,suffix='.lock'){
  const current=inspectLocalStoreLock(file,suffix);
  if(!current)return {recovered:false,missing:true};
  if(current.fingerprint!==expectedFingerprint)throw new Error('확인 중 저장소 잠금이 변경됐습니다. 다시 확인해주세요.');
  // Retain the original lock for diagnosis instead of destroying its contents.
  const destination=file+suffix+'.recovered-'+crypto.randomUUID();
  fs.renameSync(file+suffix,destination);
  return {recovered:true};
}
async function recoverLocalStoreLock(file,expectedFingerprint,suffix='.lock'){
  // A recovery marker is only moved after its owner is confirmed absent and
  // explicit native confirmation. Do not create another persistent marker.
  if(suffix==='.lock.recovery')return recoverLocalStoreLockLocked(file,expectedFingerprint,suffix);
  if(suffix!=='.lock')throw new Error('지원하지 않는 잠금입니다.');
  if(process.platform==='win32')return windowsLock(file,()=>recoverLocalStoreLockLocked(file,expectedFingerprint),true);
  const marker=file+'.lock.recovery';let descriptor;
  try{descriptor=fs.openSync(marker,'wx',0o600);}catch{throw new Error('다른 잠금 복구가 진행 중이거나 복구 잠금을 얻지 못했습니다.');}
  try{
    fs.writeFileSync(descriptor,JSON.stringify({version:1,pid:process.pid,createdAt:Date.now(),token:crypto.randomUUID()}));
    fs.fsyncSync(descriptor);
    return recoverLocalStoreLockLocked(file,expectedFingerprint);
  }
  finally{try{fs.closeSync(descriptor);}finally{fs.unlinkSync(marker);}}
}
module.exports={withLocalStoreLock,inspectLocalStoreLock,recoverLocalStoreLock};
