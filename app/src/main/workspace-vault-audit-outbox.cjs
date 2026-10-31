const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {withLocalStoreLock,inspectLocalStoreLock,recoverLocalStoreLock}=require('./local-store-lock.cjs');
const phases=new Set(['pending','approved','canceled','failed','inserted','unknown']);
const terminal=phase=>!['pending','approved'].includes(phase);

class WorkspaceVaultAuditOutbox {
  constructor(app){this.file=path.join(app.getPath('userData'),'vault-team-audit-outbox.json');this.queue=Promise.resolve();}
  validate(item){
    if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).sort().join(',')!=='agentId,conversationId,operationId,phase,sources'||!['agentId','conversationId'].every(key=>typeof item[key]==='string'&&item[key].trim()===item[key]&&item[key]&&item[key].length<=240)||typeof item.operationId!=='string'||!/^[a-f0-9-]{32,36}$/.test(item.operationId)||!phases.has(item.phase)||!Array.isArray(item.sources)||!item.sources.length||item.sources.length>128||item.sources.some(source=>!source||typeof source!=='object'||Array.isArray(source)||Object.keys(source).sort().join(',')!=='rootId,sourceMessageId'||Object.values(source).some(value=>typeof value!=='string'||!value||value.length>240))||new Set(item.sources.map(source=>source.sourceMessageId)).size!==item.sources.length)throw new Error('팀 비밀 감사 복구 기록의 형식/연결을 확인해주세요.');
  }
  read(){
    let stat;try{stat=fs.lstatSync(this.file);}catch(error){if(error.code==='ENOENT')return [];throw error;}
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8*1024*1024)throw new Error('팀 비밀 감사 복구 파일의 형식/한도를 확인해주세요.');
    const items=JSON.parse(fs.readFileSync(this.file,'utf8'));
    if(!Array.isArray(items)||items.length>128)throw new Error('팀 비밀 감사 복구 개수 한도를 확인해주세요.');
    for(const item of items)this.validate(item);
    if(new Set(items.map(item=>item.operationId)).size!==items.length)throw new Error('팀 비밀 감사 복구 ID가 중복됐습니다.');
    return items;
  }
  write(items){
    const text=JSON.stringify(items);if(items.length>128||Buffer.byteLength(text)>8*1024*1024)throw new Error('팀 비밀 감사 복구 보관 한도에 도달했습니다.');
    const temporary=this.file+'.'+crypto.randomUUID()+'.tmp';let descriptor;
    try{descriptor=fs.openSync(temporary,'wx',0o600);fs.writeFileSync(descriptor,text,'utf8');fs.fsyncSync(descriptor);fs.closeSync(descriptor);descriptor=undefined;fs.renameSync(temporary,this.file);}
    finally{if(descriptor!==undefined)fs.closeSync(descriptor);try{fs.unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}}
  }
  exclusive(action){
    const task=this.queue.then(()=>withLocalStoreLock(this.file,action));this.queue=task.catch(()=>{});return task;
  }
  attempt(action){
    // Hold the same lock through approval/input so another app cannot recover a live attempt.
    return this.exclusive(async()=>{
      let items=this.read();
      return action({
        stage:packet=>{
          this.validate(packet);const copy=structuredClone(packet),candidate=structuredClone(items),index=candidate.findIndex(item=>item.operationId===copy.operationId);
          if(index>=0){const {phase:before,...oldScope}=candidate[index],{phase:after,...newScope}=copy;const transitions={pending:['approved','canceled','failed'],approved:['inserted','unknown','failed']};if(JSON.stringify(oldScope)!==JSON.stringify(newScope)||before!==after&&!transitions[before]?.includes(after))throw new Error('기존 감사 복구 시도의 연결/종료 단계를 바꿀 수 없습니다.');candidate[index]=copy;}else{if(copy.phase!=='pending')throw new Error('감사 복구 시도는 준비 단계부터 보관해야 합니다.');candidate.push(copy);}
          this.write(candidate);items=candidate;
        },
        complete:operationId=>{if(items.some(item=>item.operationId===operationId)){const candidate=items.filter(item=>item.operationId!==operationId);this.write(candidate);items=candidate;}},
      });
    });
  }
  recover(backend){
    return this.exclusive(async()=>{
      const items=this.read();let recovered=0;
      for(const item of [...items]){
        const {phase,...scope}=item;
        const receipt=await backend.request('workspace.runtime.team.vault.receipt',scope);
        if(receipt?.tracked===true){
          if(!phases.has(receipt.phase))throw new Error('팀 감사의 저장 단계를 확인하지 못했습니다.');
          if(!terminal(receipt.phase)){
            const resultPhase=receipt.phase==='pending'?'failed':terminal(phase)?phase:'unknown';
            if(receipt.phase==='approved'&&resultPhase==='canceled')throw new Error('팀 감사의 승인과 취소 복구 상태가 다릅니다.');
            const result=await backend.request('workspace.runtime.team.vault.audit',{...scope,phase:resultPhase});
            if(result?.tracked!==true||result.phase!==resultPhase)throw new Error('팀 감사 복구 결과를 확인하지 못했습니다.');
          }
        }else if(receipt?.tracked!==false||['approved','inserted','unknown'].includes(phase))throw new Error('팀 감사의 기존 기록 여부를 확인하지 못했습니다. 복구 기록을 유지합니다.');
        // A committed terminal receipt wins over a stale local result; never replay browser input.
        items.splice(items.findIndex(value=>value.operationId===item.operationId),1);this.write(items);recovered++;
      }
      return {recovered};
    });
  }
  summary(){return this.exclusive(async()=>{const items=this.read();return {pending:items.length,limit:128};});}
  lockRecovery(target){
    if(!['team-audit','team-audit-recovery'].includes(target))throw new Error('복구할 팀 감사 저장소를 확인해주세요.');
    return {target,lock:inspectLocalStoreLock(this.file,target.endsWith('-recovery')?'.lock.recovery':'.lock')};
  }
  recoverLock(target,fingerprint){
    if(!['team-audit','team-audit-recovery'].includes(target)||typeof fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(fingerprint))throw new Error('팀 감사 복구 잠금을 다시 확인해주세요.');
    return recoverLocalStoreLock(this.file,fingerprint,target.endsWith('-recovery')?'.lock.recovery':'.lock');
  }
  async close(){await this.queue;}
}
module.exports={WorkspaceVaultAuditOutbox};
