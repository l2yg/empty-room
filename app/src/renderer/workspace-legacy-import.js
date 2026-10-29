(() => {
  const node=(tag,text)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;return item;};
  const button=(text,action)=>{const item=node('button',text);item.type='button';item.className='secondary-button';item.onclick=action;return item;};
  const dialog=node('dialog'),content=node('div'),heading=node('div'),title=node('h2','이전 작업 기록 가져오기'),list=node('div'),error=node('p'),status=node('p');
  dialog.className='routine-dialog';content.className='dialog-form';heading.className='dialog-heading';list.className='routine-list';error.className='form-error';error.setAttribute('role','alert');status.className='field-help';status.setAttribute('role','status');title.id='legacy-import-title';dialog.setAttribute('aria-labelledby',title.id);
  let busy=false,after=0,nextAfter=null,version=0;
  const close=button('닫기',()=>{if(!busy)dialog.close();}),refresh=button('처음부터 새로고침',()=>load(0)),next=button('다음 기록',()=>{if(nextAfter!==null)load(nextAfter);});heading.append(title,close);
  function sync(){for(const control of [close,refresh,next,...list.querySelectorAll('button')])control.disabled=busy;next.hidden=nextAfter===null;dialog.setAttribute('aria-busy',String(busy));}
  async function load(cursor){
    if(busy)return;busy=true;sync();error.textContent='';const current=++version;
    try{
      const result=await window.room.request('workspace.migration.sources',{after:cursor});if(current!==version||!dialog.open)return;
      after=cursor;nextAfter=result.nextAfter;list.replaceChildren();
      for(const item of result.items){const row=node('section');row.className='routine-row';row.append(node('h3',item.title||'읽을 수 없는 이전 작업'),node('p',item.projectRoot||'프로젝트 미지정'),node('p',item.error||'이전 상태: '+item.status+' · '+(item.imported?'이관 기록 있음':'미이관')));if(!item.error)row.append(button(item.imported?'저장된 원본의 추가 기록 가져오기':'기록 가져오기',()=>importItem(item)));list.append(row);}
      if(!result.items.length)list.append(node('p','더 가져올 이전 작업이 없습니다.'));status.textContent='한 페이지에 최대 20개를 표시합니다. 원본 화면과 실행 세션은 그대로 유지합니다.';
    }catch(reason){error.textContent=reason.message;}
    finally{busy=false;sync();}
  }
  async function importItem(item){
    if(busy||!confirm('현재 저장된 이전 작업 기록을 가져올까요? 원본은 유지하며 실행 세션이나 작업을 자동 재개하지 않습니다.'))return;
    busy=true;sync();error.textContent='';
    try{const result=await window.room.request('workspace.migration.import',{id:item.id,revision:item.revision});dialog.close();window.dispatchEvent(new CustomEvent('workspace:open-conversation',{detail:result.conversationId}));}
    catch(reason){error.textContent=reason.message;}
    finally{busy=false;sync();}
  }
  content.append(heading,node('p','기존 구조화 작업의 요청·결과·참여자 기록을 새 작업실로 복사합니다. 이미 가져온 동일 기록과 새 작업실에서 수정한 에이전트 설정은 유지합니다. 이전 CLI 화면 전체나 프로세스 상태를 변환하는 기능은 아닙니다. 원본이 갱신됐으면 새로고침한 뒤 다시 선택하세요.'),refresh,status,list,next,error);dialog.append(content);document.body.append(dialog);
  const open=button('이전 기록 가져오기',()=>{if(!dialog.open){dialog.showModal();load(0);}});open.className='sidebar-link';document.querySelector('.workspace-tools').append(open);
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});dialog.addEventListener('close',()=>{version++;list.replaceChildren();});
})();
