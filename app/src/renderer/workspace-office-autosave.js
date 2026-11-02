((root,factory)=>{if(typeof module==='object'&&module.exports)module.exports=factory();else root.WorkspaceOfficeAutosave=factory();})(globalThis,()=>{
  class OfficeAutosave{
    constructor({snapshot,save,enabled=()=>true,onSaved=()=>{},onError=()=>{},onBusy=()=>{},delay=800,schedule=setTimeout,cancel=clearTimeout,requestId=()=>crypto.randomUUID().replaceAll('-','')}){
      Object.assign(this,{snapshot,save,enabled,onSaved,onError,onBusy,delay,schedule,cancel,requestId});this.timer=null;this.task=null;this.packet=null;this.requested=false;this.failed=false;this.closed=false;
    }
    get busy(){return this.task!==null;}
    request(){if(this.closed)return;this.requested=true;if(this.timer!==null)this.cancel(this.timer);this.timer=null;this.kick();}
    kick(){if(this.closed||this.failed||this.task||this.timer!==null||!this.requested||!this.enabled())return;this.timer=this.schedule(()=>{this.timer=null;this.flush();},this.delay);}
    flush(force=false){
      if(this.closed||this.failed||!force&&!this.enabled())return Promise.resolve(false);
      if(this.task)return this.task;
      if(this.timer!==null)this.cancel(this.timer);this.timer=null;
      const replay=!!this.packet;
      if(!this.packet){
        if(!this.requested)return Promise.resolve(true);
        try{
          const snapshot=this.snapshot();if(snapshot===null){this.requested=false;return Promise.resolve(true);}
          if(!snapshot||!Number.isSafeInteger(snapshot.expectedRevision)||snapshot.expectedRevision<0||snapshot.expectedRevision>=Number.MAX_SAFE_INTEGER)throw new Error('DOCX 자동 보관의 예상 저장 버전을 확인하지 못했습니다.');
          this.packet=structuredClone({...snapshot,requestId:this.requestId()});
        }catch(error){this.failed=true;this.onError(error);return Promise.resolve(false);}
      }
      const packet=this.packet;this.requested=replay;
      this.task=Promise.resolve().then(async()=>{
        this.onBusy(true);
        try{const result=await this.save(structuredClone(packet));if(!Number.isSafeInteger(result?.draftRevision)||result.draftRevision!==packet.expectedRevision+1)throw new Error('DOCX 자동 보관 응답의 저장 버전을 확인하지 못했습니다.');this.onSaved(result,structuredClone(packet));this.packet=null;return true;}
        catch(error){this.failed=true;this.requested=true;this.onError(error);return false;}
      }).finally(()=>{this.task=null;this.onBusy(false);this.kick();});
      return this.task;
    }
    retry(){if(this.closed)return Promise.resolve(false);this.failed=false;return this.flush(true);}
    async drain(){
      while(!this.closed&&!this.failed){
        if(this.task){if(!await this.task)return false;}
        else if(this.requested||this.packet){if(!await this.flush(true))return false;}
        else return true;
      }
      return false;
    }
    reset(){if(this.task)throw new Error('DOCX 자동 보관 중에는 보관 상태를 초기화할 수 없습니다.');if(this.timer!==null)this.cancel(this.timer);this.timer=null;this.packet=null;this.requested=false;this.failed=false;}
    close(){if(this.task)return false;this.reset();this.closed=true;return true;}
  }
  return OfficeAutosave;
});
