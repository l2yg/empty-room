(() => {
  const node=(tag,text)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;return item;};
  const button=(text,action)=>{const item=node('button',text);item.type='button';item.className='secondary-button';item.onclick=action;return item;};
  const dialog=node('dialog'),content=node('div'),heading=node('div'),title=node('h2','산출물 보관 복구'),list=node('div'),status=node('p'),error=node('p');
  dialog.className='routine-dialog';content.className='dialog-form';heading.className='dialog-heading';list.className='routine-list';title.id='artifact-recovery-title';dialog.setAttribute('aria-labelledby',title.id);status.className='field-help';status.setAttribute('role','status');error.className='form-error';error.setAttribute('role','alert');let busy=false,epoch=0;
  const close=button('닫기',()=>{if(!busy)dialog.close();}),refresh=button('새로고침',load);heading.append(title,close);
  content.append(heading,node('p','이미 등록한 첨부의 보관함 연결만 다시 시도합니다. 모델·명령·파일 생성은 다시 실행하지 않습니다. 원래 실행 기록이 없으면 복구용 기록을 별도로 만듭니다.'),refresh,status,list,error);dialog.append(content);document.body.append(dialog);
  const open=button('산출물 보관 복구',()=>{if(!dialog.open)dialog.showModal();load();});open.id='artifact-recovery-open';open.className='sidebar-link';document.querySelector('.workspace-tools').append(open);
  function sync(){content.inert=busy;dialog.setAttribute('aria-busy',String(busy));}
  async function load(){
    if(busy)return;busy=true;sync();error.textContent='';const current=++epoch;
    try{
      const [pending,snapshot]=await Promise.allSettled([window.room.request('workspace.artifact.outbox.list'),window.room.request('workspace.snapshot')]);if(current!==epoch||!dialog.open)return;
      if(pending.status!=='fulfilled')throw pending.reason;
      const chats=snapshot.status==='fulfilled'?snapshot.value.conversations:[],agents=snapshot.status==='fulfilled'?snapshot.value.agents:[];list.replaceChildren();
      for(const item of pending.value){const row=node('section');row.className='routine-row';row.append(node('h3',chats.find(chat=>chat.id===item.conversationId)?.title||'대화 '+item.conversationId),node('p',(agents.find(agent=>agent.id===item.senderId)?.name||'에이전트 '+item.senderId)+' · 첨부 '+item.count+'개'+(item.unverifiedCount?' · 최초 해시 없음 '+item.unverifiedCount+'개':'')),node('small',new Date(item.createdAt).toLocaleString('ko-KR')));const actions=node('div');actions.className='detail-actions';actions.append(button('해시 대조 후 다시 연결',()=>act(item,false)),button('복구 기록만 지우기',()=>act(item,true)));if(item.unverifiedCount)actions.append(button('해시 없는 현재 파일 연결 검토',()=>act(item,false,true)));row.append(actions);list.append(row);}
      if(!pending.value.length)list.append(node('p','연결 대기 중인 독립 복구 기록이 없습니다.'));
    }catch(reason){if(current===epoch)error.textContent=reason.message||String(reason);}
    finally{busy=false;sync();}
  }
  async function act(item,discard,allowUnverified=false){
    if(busy)return;if(discard&&!confirm('이 복구 기록만 지울까요? 첨부·원본 파일·DB 실행 기록은 유지되지만 이 목록에서는 다시 연결할 수 없습니다.'))return;
    busy=true;sync();error.textContent='';status.textContent='처리 중…';
    try{const result=await window.room.request('workspace.artifact.outbox.'+(discard?'discard':'restore'),{id:item.id,...(allowUnverified?{allowUnverified:true}:{})});status.textContent=result.canceled?'현재 파일 연결을 취소했습니다. 복구 기록은 유지됩니다.':discard?'복구 기록만 지웠습니다.':'보관 연결 확인 '+result.saved+'개 · 남은 연결 대기 '+result.remaining+'개'+(result.remaining?' · 첨부 내용 변경·원본 해시 여부·파일 존재와 대화 참여 권한을 확인해주세요.':'');}
    catch(reason){error.textContent=reason.message;status.textContent='복구 처리를 마치지 못했습니다. 기록과 원본 파일은 자동 삭제하지 않습니다.';}
    finally{busy=false;sync();await load();}
  }
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});dialog.addEventListener('close',()=>{epoch++;});
})();
