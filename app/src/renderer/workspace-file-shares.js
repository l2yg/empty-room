(() => {
  const api=(method,params={})=>window.room.request(method,params);
  const node=(tag,text)=>{const value=document.createElement(tag);if(text!==undefined)value.textContent=text;return value;};
  const button=(text,action)=>{const value=node('button',text);value.type='button';value.className='secondary-button';value.onclick=action;return value;};
  const dialog=node('dialog');dialog.className='routine-dialog';dialog.setAttribute('aria-labelledby','file-share-title');
  const content=node('div');content.className='dialog-form';const heading=node('div');heading.className='dialog-heading';
  const title=node('h2','파일 읽기 공유');title.id='file-share-title';
  let identity=null,attachmentId=null,busy=false,epoch=0;
  const close=button('닫기',()=>{if(!busy)dialog.close();});heading.append(title,close);
  const help=node('p','같은 앱의 선택한 대화에 현재 원본 파일의 읽기 참조를 제공합니다. 원본이 바뀌면 공유 내용도 바뀝니다. 회수해도 이미 읽거나 저장한 사본과 모델의 과거 맥락은 지워지지 않습니다.');help.className='field-help';
  const label=node('label','대상 대화'),target=node('select');label.append(target);
  const grant=button('선택한 대화에 공유',()=>change(target.value,true));
  const status=node('p');status.className='field-help';status.setAttribute('role','status');
  const error=node('p');error.className='form-error';error.setAttribute('role','alert');
  const list=node('div'),history=node('div');list.className=history.className='routine-list';
  content.append(heading,help,label,grant,status,list,node('h3','최근 공유 변경'),history,error);dialog.append(content);document.body.append(dialog);
  function controls(){close.disabled=target.disabled=busy;grant.disabled=busy||!target.value;for(const button of list.querySelectorAll('button'))button.disabled=busy;}
  target.onchange=controls;
  async function load(){
    const version=++epoch,id=identity;status.textContent='공유 범위를 불러오는 중…';error.textContent='';
    try{
      const [snapshot,shares,changes,files]=await Promise.all([api('workspace.snapshot'),api('workspace.library.shares',{id}),api('workspace.library.share-history',{id}),api('workspace.library')]);
      if(!dialog.open||version!==epoch||id!==identity)return;
      const source=files.find(item=>item.id===id);if(!source)throw new Error('원본 파일을 찾을 수 없습니다.');attachmentId=source.attachment.id;title.textContent=source.attachment.name+' · 읽기 공유';
      const chats=new Map(snapshot.conversations.map(item=>[item.id,item])),owner=chats.get(source.conversationId),selected=target.value;
      const granted=new Set(shares.map(item=>item.targetId));target.replaceChildren();
      for(const chat of snapshot.conversations)if(!chat.archived&&chat.id!==source.conversationId&&!granted.has(chat.id)){const option=node('option',chat.title);option.value=chat.id;target.append(option);}
      if([...target.options].some(option=>option.value===selected))target.value=selected;
      if(owner?.archived)target.replaceChildren();
      list.replaceChildren();for(const share of shares){const row=node('section');row.className='routine-row';row.append(node('p',(chats.get(share.targetId)?.title||'대상 대화')+(chats.get(share.targetId)?.archived?' · 보관됨':'')+(share.attachmentId!==attachmentId?' · 원본 교체로 중지됨 · 회수 후 다시 공유하세요.':'')),button('공유 회수',()=>change(share.targetId,false)));list.append(row);}
      if(!shares.length)list.append(node('p','공유 중인 대화가 없습니다.'));
      history.replaceChildren(...changes.map(item=>node('p',new Date(item.updatedAt*1000).toLocaleString('ko-KR')+' · '+(chats.get(item.targetId)?.title||'대상 대화')+' · '+(item.allowed?'공유':'회수'))));
      if(!changes.length)history.append(node('p','변경 기록이 없습니다.'));
      status.textContent=owner?.archived?'원본 대화가 보관돼 새 공유와 대상 대화의 접근이 중지됐습니다. 기존 공유는 회수할 수 있습니다.':'읽기 공유 '+shares.length+'개 · 로컬 변경 기록이며 인증된 팀 감사가 아닙니다.';
      controls();
    }catch(reason){if(version!==epoch||!dialog.open)return;status.textContent='공유 범위를 불러오지 못했습니다.';error.textContent=reason.message;target.replaceChildren();list.replaceChildren();controls();}
  }
  async function change(targetId,allowed){
    if(busy||!targetId||!identity)return;
    if(!confirm(allowed?'선택한 대화와 참여 에이전트에 이 원본 파일의 읽기 참조를 공유할까요? 파일 변경도 반영됩니다.':'공유를 회수할까요? 이미 읽은 내용과 저장한 사본은 남습니다.'))return;
    busy=true;controls();error.textContent='';
    try{await api('workspace.library.share',{id:identity,attachmentId,targetId,allowed});await load();}
    catch(reason){error.textContent=reason.message;}
    finally{busy=false;controls();}
  }
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>{epoch++;identity=attachmentId=null;list.replaceChildren();history.replaceChildren();target.replaceChildren();});
  window.addEventListener('workspace:file-share-open',event=>{if(busy)return;identity=event.detail.id;attachmentId=null;if(!dialog.open)dialog.showModal();target.replaceChildren();list.replaceChildren();history.replaceChildren();controls();load();});
  window.room.onEvent(event=>{if(dialog.open&&!busy&&event.type==='workspace.updated'&&['file_share','conversation','artifact'].includes(event.kind))load();});
})();
