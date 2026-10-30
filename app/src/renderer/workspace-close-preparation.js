(() => {
  let approved=false,preparing=false,previousInert=false,generation=0;
  window.WorkspaceClosePreparation={get approved(){return approved;}};
  window.room.onCloseCancelled(()=>{generation++;approved=false;preparing=false;document.body.inert=previousInert;});
  window.room.onPrepareClose(async token=>{
    if(preparing){window.room.closePrepared(token,{ok:false,errors:['이미 종료 전 저장을 처리 중입니다. 잠시 뒤 다시 시도해주세요.']});return;}
    const current=++generation;preparing=true;previousInert=document.body.inert;document.body.inert=true;
    const pending=[];
    try{
      window.dispatchEvent(new CustomEvent('workspace:prepare-close',{detail:{waitUntil:promise=>pending.push(Promise.resolve(promise))}}));
      const results=await Promise.allSettled(pending),errors=results.filter(result=>result.status==='rejected').map(result=>String(result.reason?.message||result.reason).slice(0,500)).slice(0,20);
      if(current!==generation)return;
      approved=errors.length===0;window.room.closePrepared(token,{ok:approved,errors});
      if(!approved){preparing=false;document.body.inert=previousInert;}
    }catch(error){if(current!==generation)return;approved=false;preparing=false;document.body.inert=previousInert;window.room.closePrepared(token,{ok:false,errors:[String(error.message||error).slice(0,500)]});}
  });
})();
