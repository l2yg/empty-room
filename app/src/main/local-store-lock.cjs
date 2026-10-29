const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const net=require('node:net');

async function windowsLock(file,action){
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
    if(fs.existsSync(file+'.lock'))throw new Error('이전 방식의 저장소 잠금이 남아 있습니다. 이전 앱이 종료됐는지 확인해주세요. 기존 잠금은 자동 삭제하지 않습니다.');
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
  try{return await action();}
  finally{try{fs.closeSync(descriptor);}finally{fs.unlinkSync(lock);}}
}
function withLocalStoreLock(file,action){return process.platform==='win32'?windowsLock(file,action):fileLock(file,action);}
module.exports={withLocalStoreLock};
