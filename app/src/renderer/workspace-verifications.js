(() => {
  const node=(tag,text,className)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;if(className)item.className=className;return item;};
  const button=(text,action)=>{const item=node('button',text,'secondary-button');item.type='button';item.onclick=action;return item;};
  const dialog=node('dialog'),form=node('div',undefined,'dialog-form'),heading=node('div',undefined,'dialog-heading'),title=node('h2','검증 배정·보고'),status=node('p','','field-help'),error=node('p','','form-error'),list=node('div',undefined,'routine-list'),detail=node('div'),actions=node('div',undefined,'detail-actions');
  title.id='verification-heading';dialog.className='routine-dialog';dialog.setAttribute('aria-labelledby',title.id);status.setAttribute('role','status');error.setAttribute('role','alert');detail.hidden=true;
  let conversationId=null,names={},memberIds=[],cursor=null,epoch=0,busy=false,selected=null,rootFilter=null;
  const label=item=>item.state==='claimed'?'담당 중 · 결과 미보고':item.state==='abandoned'?'담당 종료 · 미확인':({passed:'통과 보고',failed:'실패 보고',unverified:'미확인 보고'}[item.outcome]||'미확인');
  const agent=id=>names[id]||id;
  const close=button('닫기',()=>dialog.close()),refresh=button('새로고침',()=>load(false)),more=button('더 보기',()=>load(true)),back=button('목록으로',()=>{selected=null;detail.hidden=true;list.hidden=false;sync();});
  const all=button('모든 요청 보기',()=>{if(busy)return;rootFilter=null;load(false);});
  heading.append(title,close);actions.append(back,all,refresh,more);form.append(heading,node('p','에이전트가 남긴 배정과 보고입니다. 앱이 검증 명령을 실행하거나 원본 버전을 독립 확인했다는 뜻은 아닙니다.','field-help'),actions,status,list,detail,error);dialog.append(form);document.body.append(dialog);
  function sync(){refresh.disabled=busy;more.disabled=busy;all.disabled=busy;all.hidden=!rootFilter;more.hidden=!!selected||!cursor;back.hidden=!selected;dialog.setAttribute('aria-busy',String(busy));}
  function attempt(item){
    const section=node('section',undefined,'routine-row');section.append(node('h3','시도 '+(item.attempt||1)+' · '+agent(item.agentId)),node('p',label(item),'field-help'));
    for(const [heading,value]of [['검증 대상',item.source?.path||item.subject],[item.source?.type==='verification_set'?'원본 버전 · 파일/문서 묶음 확인':item.source?.type==='document'?'원본 버전 · 문서 저장 버전/해시 확인':item.source?'원본 버전 · 파일 SHA-256 확인':'원본 버전 · 보고값',item.revision],['방법·판정 기준',item.method],['실제 근거 · 에이전트 보고',item.evidence||'보고된 근거 없음'],['미확인 범위',item.limitations||'보고된 미확인 범위 없음'],['재배정 이유',item.reclaimReason]])if(value)section.append(node('h4',heading),node('pre',value,'file-text'));
    if(item.source)section.append(node('p','배정 시 원본 버전 확인 '+new Date(item.source.capturedAt*1000).toLocaleString('ko-KR')+(item.reportSource?' · 보고 시 재대조 '+new Date(item.reportSource.capturedAt*1000).toLocaleString('ko-KR'):'')+' · 검증 명령이나 보고 내용 자체를 독립 확인한 것은 아닙니다.','field-help'));
    if(item.source?.files){const files=node('details');files.append(node('summary','묶음 파일 '+item.source.files.length+'개'));for(const file of item.source.files)files.append(node('pre',file.path+'\nSHA-256 '+file.sha256+'\n'+file.size+' bytes','file-text'));section.append(files);}
    if(item.source?.items){const sources=node('details');sources.append(node('summary','묶음 원본 '+item.source.items.length+'개'));for(const source of item.source.items)sources.append(node('pre',(source.type==='document'?'문서 · 저장 버전 '+source.documentRevision:'파일')+'\n'+source.path+'\nSHA-256 '+source.sha256,'file-text'));section.append(sources);}
    section.append(node('p','배정 '+new Date((item.claimedAt||item.createdAt)*1000).toLocaleString('ko-KR')+(item.reportedAt?' · 보고 '+new Date(item.reportedAt*1000).toLocaleString('ko-KR'):item.abandonedAt?' · 미보고 정리 '+new Date(item.abandonedAt*1000).toLocaleString('ko-KR'):''),'field-help'));return section;
  }
  function reassignForm(item){
    const section=node('section',undefined,'routine-row'),form=node('form',undefined,'dialog-form'),targetLabel=node('label','재검증 담당'),target=node('select'),reasonLabel=node('label','다시 확인할 이유와 범위'),reason=node('textarea'),send=node('button','담당자에게 재검증 전송','primary-button');
    section.append(node('h3','실패·미확인 검증 다시 배정'),node('p','선택한 참여자에게 메시지를 보내 새 검증 시도를 시작합니다. 모델 사용량이 발생할 수 있으며 원래 요청의 실행 금지·승인 범위는 유지합니다.','field-help'));
    for(const id of memberIds){const option=node('option',agent(id));option.value=id;target.append(option);}target.required=true;reason.required=true;reason.maxLength=1000;reason.rows=3;send.type='submit';targetLabel.append(target);reasonLabel.append(reason);form.append(targetLabel,reasonLabel,send);section.append(form);let pending=null;
    form.onsubmit=async event=>{
      event.preventDefault();if(busy||!form.reportValidity())return;
      const packet={id:item.id,conversationId,attempt:item.attempt||1,agentId:target.value,reason:reason.value.trim()},signature=JSON.stringify(packet);
      if(!packet.reason)return;
      if(pending&&pending.signature!==signature&&!confirm('이전 재배정의 응답을 확인하지 못했습니다. 배정 목록을 먼저 확인해주세요. 변경한 내용으로 다시 요청할까요?'))return;
      if(!pending||pending.signature!==signature)pending={signature,operationId:crypto.randomUUID()};
      busy=true;form.inert=true;sync();error.textContent='';const token=++epoch;let sent=false;
      try{await window.room.request('workspace.verification.reassign',{...packet,clientOperationId:pending.operationId});if(token!==epoch||!dialog.open)return;sent=true;status.textContent='재검증 메시지를 전달했습니다. 실행 결과는 아직 확인되지 않았습니다.';}
      catch(reason){if(token===epoch)error.textContent=reason.message||String(reason);}
      finally{if(token===epoch){busy=false;form.inert=false;sync();if(sent)await show(item.id);}}
    };return section;
  }
  async function show(id){
    if(busy)return;busy=true;sync();error.textContent='';const token=++epoch;
    try{const item=await window.room.request('workspace.verification.get',{conversationId,id});if(token!==epoch||!dialog.open)return;selected=id;detail.replaceChildren(attempt(item));
      const request=node('section',undefined,'routine-row');request.append(node('h3','원래 사용자 요청'));
      if(item.request?.available){request.append(node('pre',item.request.body||'첨부/스킬로 전달한 요청입니다.','file-text'));if(item.request.truncated)request.append(node('p','처음 2,000자만 표시합니다. 원래 요청에서 전체 내용을 확인하세요.','field-help'));request.append(button('원래 요청으로 이동',()=>{const target={conversationId,messageId:item.rootId};dialog.close();window.dispatchEvent(new CustomEvent('workspace:open-message',{detail:target}));}));}
      else request.append(node('p','원래 사용자 요청을 찾을 수 없습니다. 검증 보고와 이력은 그대로 유지됩니다.','field-help'));
      detail.prepend(request);
      request.append(button('이 요청의 검증만 보기',()=>{if(busy)return;rootFilter=item.rootId;load(false);}));
      if(item.canReassign&&memberIds.length)detail.append(reassignForm(item));
      if(item.history?.length){const history=node('details'),summary=node('summary','이전 시도 '+item.history.length+'개');history.append(summary,...item.history.map(attempt));detail.append(history);}
      detail.append(node('p','원래 사용자 요청 ID: '+item.rootId,'detail-path'));list.hidden=true;detail.hidden=false;status.textContent='검증 상세 · '+label(item);sync();back.focus();
    }catch(reason){if(token===epoch)error.textContent=reason.message||String(reason);}finally{if(token===epoch){busy=false;sync();}}
  }
  async function load(append){
    if(busy||!conversationId)return;busy=true;sync();error.textContent='';const token=++epoch;
    try{const result=await window.room.request('workspace.verification.list',{conversationId,...(rootFilter?{rootId:rootFilter}:{}),...(append&&cursor?{cursor}:{})});if(token!==epoch||!dialog.open)return;
      if(!append){list.replaceChildren();selected=null;detail.hidden=true;list.hidden=false;}
      for(const item of result.items){const row=node('section',undefined,'routine-row'),open=button('근거·이력 보기',()=>show(item.id));row.append(node('h3',item.source?.path||item.subject),node('p',agent(item.agentId)+' · 시도 '+item.attempt+' · '+label(item),'field-help'),node('p','버전 '+item.revision,'detail-path'),open);list.append(row);}
      cursor=result.nextCursor;if(!list.children.length)list.append(node('p','이 범위에 기록된 검증 배정이 없습니다.','field-help'));status.textContent=(rootFilter?'선택한 요청 · ':'모든 요청 · ')+'검증 배정 '+list.querySelectorAll('section').length+'개 표시'+(cursor?' · 다음 항목 있음':'');
    }catch(reason){if(token===epoch)error.textContent=reason.message||String(reason);}finally{if(token===epoch){busy=false;sync();}}
  }
  dialog.addEventListener('close',()=>{epoch++;busy=false;conversationId=null;});
  window.WorkspaceVerifications={open(id,options={}){epoch++;busy=false;conversationId=id;names=options.names||{};memberIds=options.memberIds||[];cursor=null;selected=null;rootFilter=options.rootId||null;list.replaceChildren();detail.replaceChildren();detail.hidden=true;list.hidden=false;title.textContent=(options.title||'대화')+' · 검증 배정·보고';if(!dialog.open)dialog.showModal();load(false);}};
})();
