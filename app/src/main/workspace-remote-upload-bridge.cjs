const {registerRemoteUpload,removeRemoteUpload}=require('./workspace-remote-upload-catalog.cjs');

class WorkspaceRemoteUploadBridge{
  constructor({backend,store,attachments}){this.backend=backend;this.store=store;this.attachments=attachments;this.closed=false;this.maintenanceJob=null;this.lastMaintenanceError=null;}
  async call(token,action,params){
    const packet=await this.backend.request('workspace.runtime.team.remote',{token,action,params});
    if(packet?.ok===true)return packet.result;
    const error=new Error('업로드의 현재 인증·공유 범위와 요청 상태를 확인해주세요.');error.statusCode=packet?.status===403?403:409;throw error;
  }
  async receive(token,params,chunks,{active=()=>true}={}){
    if(this.closed)throw new Error('업로드 연결이 종료 중입니다.');
    const grant=await this.call(token,'upload.prepare',params);
    if(grant.state==='ready')return grant;
    const valid=()=>!this.closed&&active();
    return this.store.store(grant,chunks,async record=>{
      if(!valid())throw new Error('업로드 등록 전에 연결이 종료됐습니다.');
      const current=await this.call(token,'upload.prepare',params);
      if(!valid())throw new Error('업로드 권한 확인 중 연결이 종료됐습니다.');
      if(current.state==='ready')return current;
      if(current.state!=='pending'||['id','name','size','sha256','conversationId'].some(key=>current[key]!==grant[key]))throw new Error('업로드 준비 정보가 변경됐습니다.');
      const attachment=registerRemoteUpload(this.attachments,record,this.store.canonical);
      return this.call(token,'upload.finish',{shareId:params.shareId,operationId:params.operationId,attachment});
    },{active:valid});
  }
  async cancel(token,params){
    if(this.closed)throw new Error('업로드 연결이 종료 중입니다.');
    const result=await this.call(token,'upload.cancel',params);
    // The response is the cancellation request, not a claim that cleanup has
    // finished. A busy native store keeps its reservation until the next pass.
    this.maintain().catch(()=>{});return result;
  }
  maintain(){
    if(this.closed)return Promise.resolve({stopped:true});
    if(this.maintenanceJob)return this.maintenanceJob;
    const job=(async()=>{
      const claims=await this.backend.request('workspace.runtime.team.upload.maintenance',{action:'claim'});let cleaned=0,failed=0;
      if(!Array.isArray(claims)||claims.length>20)throw new Error('업로드 정리 선점 응답을 확인해주세요.');
      for(const claim of claims){
        if(this.closed)break;
        try{
          await this.store.cleanup(claim.id,async(id,root)=>{
            const checked=await this.backend.request('workspace.runtime.team.upload.maintenance',{action:'check',id,cleanupToken:claim.cleanupToken});
            if(checked?.id!==id||checked.state!=='cleaning')throw new Error('업로드 정리 선점을 확인하지 못했습니다.');
            removeRemoteUpload(this.attachments,id,root);
          });
          const confirmed=await this.backend.request('workspace.runtime.team.upload.maintenance',{action:'complete',id:claim.id,cleanupToken:claim.cleanupToken});
          if(confirmed?.id!==claim.id||confirmed.state!=='canceled')throw new Error('업로드 정리 완료 상태를 확인하지 못했습니다.');cleaned++;
        }catch{failed++;}
      }
      if(failed)this.lastMaintenanceError='일부 업로드 정리가 미확인입니다. 예약 용량을 유지하고 다음 선점에서 다시 확인합니다.';else if(cleaned)this.lastMaintenanceError=null;
      return {cleaned,failed};
    })();
    this.maintenanceJob=job;job.then(()=>{if(this.maintenanceJob===job)this.maintenanceJob=null;},()=>{this.lastMaintenanceError='업로드 정리 상태를 확인하지 못했습니다.';if(this.maintenanceJob===job)this.maintenanceJob=null;});return job;
  }
  async close(){this.closed=true;await this.store.close();if(this.maintenanceJob)await Promise.allSettled([this.maintenanceJob]);}
}

module.exports={WorkspaceRemoteUploadBridge};
