(() => {
  const node=(tag,text)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;return item;};
  const button=(text,action)=>{const item=node('button',text);item.type='button';item.className='secondary-button';item.onclick=action;return item;};
  const dialog=node('dialog'),content=node('div'),heading=node('div'),title=node('h2','이전 CLI 화면 기록'),list=node('div'),preview=node('pre'),error=node('p'),status=node('p');
  dialog.className='routine-dialog';content.className='dialog-form';heading.className='dialog-heading';list.className='routine-list';preview.className='file-text';preview.hidden=true;error.className='form-error';error.setAttribute('role','alert');status.className='field-help';status.setAttribute('role','status');title.id='terminal-history-title';dialog.setAttribute('aria-labelledby',title.id);
  let busy=false,nextAfter=null,version=0,selected=null;
  const target=node('select'),targetLabel=node('label','문서 사본을 보관할 대화');targetLabel.append(target);
  const archive=button('선택한 대화에 문서로 보관',async()=>{
    if(busy||!selected||!target.value)return;
    if(!confirm('화면 자료를 선택한 대화의 문서로 저장할까요? 해당 대화의 에이전트가 문서 도구로 읽을 수 있으며, 문서 저장 이벤트 루틴이 실행될 수 있습니다. 원본은 유지하고 메시지는 자동 전송하지 않습니다.'))return;
    busy=true;sync();error.textContent='';
    try{const result=await window.room.request('workspace.terminalHistory.document',{id:selected.id,revision:selected.revision,conversationId:target.value});status.textContent=result.existing?'이 화면의 문서 사본이 이미 있습니다. 선택한 대화의 문서에서 확인할 수 있습니다.':'문서 사본을 저장했습니다. 선택한 대화의 문서에서 확인할 수 있습니다.';}
    catch(reason){error.textContent=reason.message;}
    finally{busy=false;sync();}
  });target.onchange=()=>sync();
  const close=button('닫기',()=>{if(!busy)dialog.close();}),refresh=button('처음부터 새로고침',()=>load('')),next=button('다음 기록',()=>{if(nextAfter)load(nextAfter);}),back=button('목록으로',()=>{preview.hidden=true;preview.textContent='';list.hidden=false;back.hidden=true;sync();});back.hidden=true;heading.append(title,close);
  function sync(){for(const control of [close,refresh,next,back,...list.querySelectorAll('button')])control.disabled=busy;target.disabled=busy;archive.disabled=busy||!selected||preview.hidden||!target.value;archive.hidden=targetLabel.hidden=preview.hidden;next.hidden=!nextAfter||!preview.hidden;dialog.setAttribute('aria-busy',String(busy));}
  async function load(after){
    if(busy)return;busy=true;sync();error.textContent='';const current=++version;
    try{
      const [result,snapshot]=await Promise.all([window.room.request('workspace.terminalHistory.list',{after}),window.room.request('workspace.snapshot')]);if(current!==version||!dialog.open)return;
      const previous=target.value||document.querySelector('#composer').dataset.conversationId;target.replaceChildren();const empty=node('option','보관할 대화를 선택하세요');empty.value='';target.append(empty);for(const chat of snapshot.conversations.filter(item=>!item.archived)){const option=node('option',chat.title);option.value=chat.id;target.append(option);}if([...target.options].some(option=>option.value===previous))target.value=previous;
      list.replaceChildren();list.hidden=false;preview.hidden=true;preview.textContent='';back.hidden=true;nextAfter=result.nextAfter;
      for(const item of result.items){const row=node('section');row.className='routine-row';row.append(node('h3',item.name||'읽을 수 없는 CLI 기록'),node('p',item.error||item.provider+' · '+item.cwd));if(!item.error){if(item.savedAt)row.append(node('p',new Date(item.savedAt).toLocaleString('ko-KR')));row.append(button('저장된 화면 읽기',()=>read(item)));}list.append(row);}
      if(!result.items.length)list.append(node('p','저장된 CLI 화면 기록이 없습니다.'));status.textContent='저장된 시점의 화면입니다. 현재 실행 상태를 조회하거나 CLI를 재개하지 않습니다.';
    }catch(reason){error.textContent=reason.message;}
    finally{busy=false;sync();}
  }
  async function read(item){
    if(busy)return;busy=true;sync();error.textContent='';const current=++version;
    try{
      const result=await window.room.request('workspace.terminalHistory.read',{id:item.id,revision:item.revision});if(current!==version||!dialog.open)return;
      preview.textContent=result.text||'저장된 화면에 표시할 텍스트가 없습니다.';preview.hidden=false;list.hidden=true;back.hidden=false;
      selected={id:result.id,revision:result.revision};
      status.textContent=result.name+' · 저장된 화면의 텍스트 복원본입니다. 색상·이미지·링크·실행 상태는 복원하지 않습니다.'+(result.truncated?' 최신 부분만 표시합니다.':'');
    }catch(reason){error.textContent=reason.message;}
    finally{busy=false;sync();}
  }
  content.append(heading,node('p','기존 화면 파일은 읽기 전용으로 보존합니다. 최대 10,000행·20만 자를 텍스트로 복원하며 파일/화면/처리 시간 한도를 넘는 기록은 오류로 표시합니다. 화면에 개인정보가 있을 수 있으며 모델에 자동 전송하지 않습니다. 문서 사본은 크기에 따라 최근 일부만 저장하며 해당 대화의 문서 접근 범위를 따릅니다.'),refresh,back,status,list,preview,targetLabel,archive,next,error);dialog.append(content);document.body.append(dialog);
  const open=button('이전 CLI 화면 기록',()=>{if(!dialog.open){dialog.showModal();load('');}});open.className='sidebar-link';document.querySelector('.workspace-tools').append(open);
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});dialog.addEventListener('close',()=>{version++;selected=null;list.replaceChildren();preview.textContent='';});
})();
