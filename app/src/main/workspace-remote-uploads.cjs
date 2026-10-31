const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {withLocalStoreLock}=require('./local-store-lock.cjs');
const {readRemoteDownload}=require('./workspace-remote-files.cjs');

class WorkspaceRemoteUploads{
  constructor(directory){this.directory=path.resolve(directory);this.canonical=null;this.rootIdentity=null;this.jobs=new Set();this.closing=false;this.abort=new AbortController();}
  async next(iterator,deadline){
    if(this.abort.signal.aborted)throw new Error('업로드 저장소가 종료 중입니다.');
    let timer,stopped;
    const interrupted=new Promise((resolve,reject)=>{stopped=()=>reject(new Error('업로드 수신이 중단됐습니다.'));this.abort.signal.addEventListener('abort',stopped,{once:true});timer=setTimeout(stopped,Math.max(1,deadline-performance.now()));});
    try{return await Promise.race([iterator.next(),interrupted]);}
    finally{clearTimeout(timer);this.abort.signal.removeEventListener('abort',stopped);}
  }
  async root(){
    await fs.mkdir(this.directory,{recursive:true});
    const stat=await fs.lstat(this.directory,{bigint:true});if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('업로드 전용 저장소를 확인해주세요.');
    const canonical=await fs.realpath(this.directory);
    if(this.canonical&&this.canonical!==canonical)throw new Error('업로드 저장소 경로가 변경됐습니다.');
    if(this.rootIdentity&&(this.rootIdentity.dev!==stat.dev||this.rootIdentity.ino!==stat.ino))throw new Error('업로드 저장소 디렉터리가 교체됐습니다.');
    this.canonical=canonical;this.rootIdentity={dev:stat.dev,ino:stat.ino};return canonical;
  }
  id(value){if(typeof value!=='string'||!/^[a-f0-9]{32}$/.test(value))throw new Error('업로드 준비 ID를 확인해주세요.');return value;}
  async files(root){
    const entries=await fs.readdir(root,{withFileTypes:true});
    if(entries.length>4096)throw new Error('업로드 저장소의 4,096개 파일 한도에 도달했습니다.');
    let size=0;
    for(const entry of entries){
      if(entry.name==='.state.lock'||entry.name==='.state.lock.recovery')continue;
      if(!/^[a-f0-9]{32}\.(?:json|part|data\.[a-z0-9]{1,12})$/.test(entry.name))throw new Error('업로드 저장소에 확인할 수 없는 항목이 있습니다.');
      const stat=await fs.lstat(path.join(root,entry.name));
      if(!stat.isFile()||stat.isSymbolicLink())throw new Error('업로드 저장소의 일반 파일만 처리할 수 있습니다.');
      size+=stat.size;
    }
    return {entries,size};
  }
  run(action){
    if(this.closing)return Promise.reject(new Error('업로드 저장소가 종료 중입니다.'));
    const job=(async()=>{const root=await this.root();return withLocalStoreLock(path.join(root,'.state'),async()=>{if(await this.root()!==root)throw new Error('업로드 저장소가 변경됐습니다.');return action(root);});})();
    this.jobs.add(job);job.then(()=>this.jobs.delete(job),()=>this.jobs.delete(job));return job;
  }
  async unlink(file){
    if(path.dirname(file)!==this.canonical||await this.root()!==this.canonical)throw new Error('업로드 정리 경로를 확인해주세요.');
    let stat;try{stat=await fs.lstat(file);}catch(error){if(error.code==='ENOENT')return;throw error;}
    if(!stat.isFile()||stat.isSymbolicLink())throw new Error('업로드 정리 대상이 일반 파일이 아닙니다.');
    await fs.unlink(file);
  }
  store(grant,chunks,commit,{active=()=>true}={}){
    return this.run(async root=>{
      const id=this.id(grant?.id),name=grant.name;
      if(grant.state!=='pending'||typeof name!=='string'||!name.trim()||name==='.'||name==='..'||[...name].length>200||/[\\/\x00-\x1f\x7f]/.test(name)||!Number.isSafeInteger(grant.size)||grant.size<0||grant.size>67108864||!/^[a-f0-9]{64}$/.test(grant.sha256||'')||!Number.isFinite(grant.expiresAt)||typeof commit!=='function')throw new Error('호스트가 확인한 업로드 준비 정보를 사용해주세요.');
      const extension=path.extname(name).slice(1).toLowerCase(),suffix=/^[a-z0-9]{1,12}$/.test(extension)?extension:'bin';
      const manifest={version:1,id,name,size:grant.size,sha256:grant.sha256,extension:suffix},manifestPath=path.join(root,id+'.json'),partial=path.join(root,id+'.part'),destination=path.join(root,id+'.data.'+suffix);
      const valid=()=>!this.closing&&active()&&Date.now()/1000<grant.expiresAt;
      if(!valid())throw new Error('업로드 준비가 만료되거나 중단됐습니다.');
      const listing=await this.files(root);let previous;
      try{const stat=await fs.lstat(manifestPath);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)throw new Error('업로드 원장 형식을 확인해주세요.');previous=JSON.parse(await fs.readFile(manifestPath,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
      if(previous&&JSON.stringify(previous)!==JSON.stringify(manifest))throw new Error('같은 업로드 ID에 다른 내용을 저장할 수 없습니다.');
      if(!previous){
        if(listing.entries.some(entry=>entry.name.startsWith(id+'.')))throw new Error('원장 없는 업로드 파일이 남아 있습니다. 정리 후 다시 확인해주세요.');
        if(listing.entries.length+3>4096||listing.size+grant.size+4096>1073741824)throw new Error('업로드 저장소의 1GiB/4,096개 파일 한도에 도달했습니다.');
        const handle=await fs.open(manifestPath,'wx',0o600);try{await handle.writeFile(JSON.stringify(manifest),'utf8');await handle.sync();}finally{await handle.close();}
      }
      let exists=false;try{await fs.lstat(destination);exists=true;}catch(error){if(error.code!=='ENOENT')throw error;}
      if(exists){
        if((await readRemoteDownload(()=>({path:destination}),id,{expectedPath:destination,revision:grant.sha256,active:valid})).data.length!==grant.size)throw new Error('기존 업로드 크기가 다릅니다.');
      }else{
        // A leftover partial belongs to this immutable manifest; the global
        // store lock excludes another participating writer before removal.
        await this.unlink(partial);
        const current=await this.files(root);if(current.size+grant.size>1073741824)throw new Error('업로드 저장소 용량 한도에 도달했습니다.');
        const handle=await fs.open(partial,'wx',0o600),hash=crypto.createHash('sha256'),deadline=performance.now()+90000;let received=0,iterator;
        try{
          iterator=chunks[Symbol.asyncIterator]();
          while(true){
            const part=await this.next(iterator,deadline);if(part.done)break;const chunk=part.value;
            if(!valid()||performance.now()>deadline||!(chunk instanceof Uint8Array))throw new Error('업로드 수신이 중단됐습니다.');
            received+=chunk.length;if(received>grant.size)throw new Error('업로드가 준비한 크기를 초과했습니다.');
            hash.update(chunk);let offset=0;while(offset<chunk.length){const result=await handle.write(chunk,offset,chunk.length-offset,null);if(!result.bytesWritten)throw new Error('업로드 파일 쓰기가 중단됐습니다.');offset+=result.bytesWritten;}
          }
          if(!valid()||performance.now()>deadline||received!==grant.size||hash.digest('hex')!==grant.sha256)throw new Error('업로드 크기 또는 SHA-256이 일치하지 않습니다.');
          await handle.sync();
        }finally{await handle.close();try{if(iterator?.return)Promise.resolve(iterator.return()).catch(()=>{});}catch{}}
        if(!valid())throw new Error('업로드 확정 전에 요청이 종료됐습니다.');
        await fs.link(partial,destination);
        await fs.unlink(partial);
        if((await readRemoteDownload(()=>({path:destination}),id,{expectedPath:destination,revision:grant.sha256,active:valid})).data.length!==grant.size)throw new Error('저장한 업로드 크기가 다릅니다.');
      }
      if(!valid())throw new Error('업로드 확정 전에 요청이 종료됐습니다.');
      // Keep the same lock until catalog registration and the backend's
      // idempotent commit have resolved. Unknown outcomes retain the files.
      return commit({id,path:destination,name,kind:'file',size:grant.size});
    });
  }
  cleanup(id,removeCatalog){
    return this.run(async root=>{
      this.id(id);if(typeof removeCatalog!=='function')throw new Error('호스트의 카탈로그 정리 경로가 필요합니다.');
      const listing=await this.files(root),targets=listing.entries.filter(entry=>entry.name.startsWith(id+'.'));
      await removeCatalog(id,root);
      // Delete only the exact validated regular files; never recurse or follow
      // a path supplied by a remote client or by a stored manifest.
      for(const entry of targets)await this.unlink(path.join(root,entry.name));
      return {id,removed:true};
    });
  }
  async close(){this.closing=true;this.abort.abort();await Promise.allSettled([...this.jobs]);}
}

module.exports={WorkspaceRemoteUploads};
