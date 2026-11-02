(() => {
  const $=id=>document.getElementById(id),api=(method,params={})=>window.room.request(method,params);
  const state={agents:new Map(),conversations:new Map(),messages:new Map(),selected:null,approvals:new Map(),reply:null,loading:false};
  const drafts=new Map(),rendered=new Map(),messageLoad=new window.WorkspaceMessageLoad();let searchVersion=0,provider=null,providerVersion=0;
  const markingRead=new Set();
  let historyCursor=null,historyBusy=false,historyAnchor=null;
  const historyControls=node('div','detail-actions'),olderMessages=button('이전 메시지 100개 보기',loadOlderMessages),recentMessages=button('최근 메시지로',()=>select(state.selected).catch(report)),historyStatus=node('span','field-help');historyControls.append(olderMessages,recentMessages,historyStatus);$('messages').before(historyControls);historyControls.hidden=true;
  historyControls.id='message-history-controls';historyStatus.setAttribute('role','status');
  function syncHistory(){historyControls.hidden=!state.selected;olderMessages.hidden=!historyCursor;olderMessages.disabled=historyBusy||state.loading;recentMessages.hidden=!historyAnchor;historyStatus.textContent=historyAnchor?'과거 요청 위치까지의 기록입니다. 이후 기록은 최근 메시지에서 확인하세요.':historyCursor?'최근 기록부터 표시합니다.':'대화의 이전 기록을 모두 불러왔습니다.';}
  async function loadOlderMessages(){
    const id=state.selected,token=messageLoad.current,cursor=historyCursor;if(!id||!cursor||historyBusy||state.loading)return;historyBusy=true;syncHistory();const scroll=$('conversation-scroll'),anchor=$('messages').firstElementChild,top=anchor?.getBoundingClientRect().top;
    try{const page=await api('workspace.conversation.page',{id,beforeId:cursor});if(!messageLoad.isCurrent(token)||state.selected!==id)return;const changed=[];
      for(const message of page.messages){const previous=state.messages.get(message.id);if(!previous||(message.updatedAt??message.createdAt)>(previous.updatedAt??previous.createdAt)){state.messages.set(message.id,message);changed.push(message);}}
      renderMessages(changed);const fragment=document.createDocumentFragment();for(const message of page.messages){const entry=rendered.get(message.id);if(entry)fragment.append(entry.root);}$('messages').prepend(fragment);historyCursor=page.previousCursor;if(anchor?.isConnected&&top!==undefined)scroll.scrollTop+=anchor.getBoundingClientRect().top-top;
    }catch(error){if(messageLoad.isCurrent(token))report(new Error('이전 기록을 읽지 못했습니다. 현재 기록은 유지합니다. '+error.message));}finally{historyBusy=false;syncHistory();}
  }
  let approvalVersion=0;
  const approvalCards=new Map();
  const executions=new Map();let executionVersion=0;
  let projectFilter='*',projectOptions='';try{projectFilter=localStorage.getItem('empty-room-project-filter')||'*';}catch{}
  const attachmentDrafts=new Map(),uploads=new Set(),sending=new Set(),sendOperations=new Map();let previewFileId=null,libraryVersion=0;
  const skillDrafts=new Map(),skillChips=node('div','attachment-list');skillChips.id='skill-drafts';skillChips.setAttribute('aria-label','선택한 스킬');$('composer').prepend(skillChips);
  const composerRecords=new Map(),composerReplies=new Map(),composerNotice=node('div','field-help');composerNotice.setAttribute('role','status');$('composer').before(composerNotice);
  async function loadComposer(id){
    if(composerRecords.has(id))return;
    try{const item=await api('workspace.composer.get',{conversationId:id});composerRecords.set(id,{revision:item.revision,pending:item.draft,ready:!item.draft,persisted:JSON.stringify(item.draft),chain:Promise.resolve()});}
    catch(error){composerRecords.set(id,{ready:false,error:error.message,chain:Promise.resolve()});}
  }
  function composerSnapshot(id){
    const body=state.selected===id?$('message-input').value:drafts.get(id)||'',reply=state.selected===id?state.reply:composerReplies.get(id),attachments=(attachmentDrafts.get(id)||[]).map(file=>({id:file.id,name:file.name,size:file.size||0})),skills=(skillDrafts.get(id)||[]).map(skill=>({id:skill.id,inputValues:{...skill.inputValues}}));
    return body||reply||attachments.length||skills.length?{body,replyTo:reply?.id||null,attachments,skills}:null;
  }
  function messageTargets(chat,body,reply){const targets=chat.members.filter(id=>body.includes('@'+name(id)));if(!targets.length)targets.push(reply?.senderId!=='user'&&chat.members.includes(reply?.senderId)?reply.senderId:chat.resultOwnerId);return targets;}
  function scheduleComposer(){
    const id=state.selected,record=composerRecords.get(id);if(!record?.ready||record.busy)return;
    record.latest=composerSnapshot(id);clearTimeout(record.timer);if(JSON.stringify(record.latest)===record.persisted)return;
    drainComposer(id);
  }
  function drainComposer(id){
    const record=composerRecords.get(id);if(!record?.ready||record.busy||record.autoFlush)return;
    const task=flushComposer(id);record.autoFlush=task;
    task.then(saved=>{
      if(composerRecords.get(id)!==record||record.autoFlush!==task)return;
      record.autoFlush=null;
      if(saved&&record.ready&&record.latest!==undefined&&JSON.stringify(record.latest)!==record.persisted)drainComposer(id);
    }).catch(error=>{
      if(composerRecords.get(id)!==record||record.autoFlush!==task)return;
      record.autoFlush=null;record.ready=false;record.error=error.message;if(state.selected===id)renderComposer();
    });
  }
  async function flushComposer(id){
    const record=composerRecords.get(id);if(!record?.ready)return false;clearTimeout(record.timer);
    const draft=record.latest===undefined?composerSnapshot(id):record.latest,signature=JSON.stringify(draft);
    const task=record.chain.then(async()=>{
      if(!record.ready)return false;if(signature===record.persisted)return true;
      try{const saved=await api('workspace.composer.save',{conversationId:id,expectedRevision:record.revision,draft});record.revision=saved.revision;record.persisted=signature;return true;}
      catch(error){record.ready=false;record.error=error.message;if(state.selected===id)renderComposer();return false;}
    });record.chain=task.then(()=>{});return task;
  }
  async function resolveComposer(restore){
    const id=state.selected,record=composerRecords.get(id);if(!record||record.busy)return;
    if(restore&&composerSnapshot(id)&&!confirm('현재 작성 중인 내용을 보관 초안으로 바꿀까요?'))return;
    if(!restore&&!confirm('보관된 작성 초안만 지울까요? 현재 입력과 전송 기록은 유지합니다.'))return;
    const before=JSON.stringify(composerSnapshot(id));record.busy=true;renderComposer();
    try{
      if(restore){
        const source=record.pending,inspection=await api('workspace.composer.inspect',{conversationId:id}),skills=inspection.skills;
        if(state.selected!==id||composerRecords.get(id)!==record)return;
        if(JSON.stringify(composerSnapshot(id))!==before)throw new Error('복구 준비 중 작성 내용이 바뀌어 적용하지 않았습니다. 현재 입력을 유지합니다.');
        if(inspection.revision!==record.revision)throw new Error('다른 편집에서 보관 초안이 바뀌었습니다. 보관 상태를 다시 확인해주세요.');
        $('message-input').value=source.body;drafts.set(id,source.body);attachmentDrafts.set(id,source.attachments.map(file=>({...file})));
        skillDrafts.set(id,source.skills.map(item=>{const skill=skills.find(skill=>skill.id===item.id);return {id:item.id,name:skill?.name||'삭제되었거나 사용할 수 없는 스킬',inputVariables:skill?.inputVariables||Object.keys(item.inputValues),inputValues:{...item.inputValues}};}));
        state.reply=source.replyTo?(state.messages.get(source.replyTo)||inspection.reply||{id:source.replyTo,senderId:'user',body:'원래 답장을 찾지 못했습니다. 연결을 확인하거나 취소해주세요.'}):null;composerReplies.set(id,state.reply);
        record.warning=inspection.issues.length?'초안은 복구했지만 연결 확인이 필요합니다. '+inspection.issues.join(' '):'작성 초안을 복구했습니다. 전송 시 첨부·스킬·답장 연결을 다시 확인합니다.';
      }else{const saved=await api('workspace.composer.save',{conversationId:id,expectedRevision:record.revision,draft:null});record.revision=saved.revision;record.persisted='null';}
      record.pending=null;record.error=null;record.ready=true;
    }catch(error){record.error=error.message;}finally{record.busy=false;if(state.selected===id)renderComposer();}
  }
  function renderComposerNotice(){
    const id=state.selected,record=composerRecords.get(id);composerNotice.replaceChildren();composerNotice.hidden=!id;
    if(!record){composerNotice.textContent='작성 초안 확인 중…';return;}
    if(record.pending){composerNotice.append(node('span','','보관된 작성 초안이 있습니다. '),button('초안 복구',()=>resolveComposer(true)),button('보관 초안 폐기',()=>resolveComposer(false)));}
    if(record.error){composerNotice.append(node('span','form-error','자동 보관 중지: '+record.error),button('보관 상태 다시 확인',async()=>{if(record.busy)return;record.busy=true;await record.chain;composerRecords.delete(id);await loadComposer(id);if(state.selected===id)renderComposer();}));}
    if(record.warning)composerNotice.append(node('span','',record.warning));composerNotice.inert=!!record.busy;
    if(record.ready&&!record.warning)composerNotice.textContent='작성 내용은 이 대화의 초안으로 자동 보관됩니다.';
  }
  const agentCopyNote=node('p','field-help','역할·제공자·모델·프로젝트·소통 및 권한 도구 설정을 복사합니다. 대화·실행 세션·스킬 연결·예약은 가져오지 않습니다. 저장 전 내용을 확인하세요.');agentCopyNote.hidden=true;$('agent-dialog-title').parentElement.after(agentCopyNote);
  const markdown=window.markdownit({html:false,linkify:true,breaks:true});
  const paths={add:'M12 5v14M5 12h14',close:'m6 6 12 12M6 18 18 6',send:'M12 19V5m-6 6 6-6 6 6',detail:'M4 4h16v16H4zM14 4v16',menu:'M4 6h16M4 12h16M4 18h16',attach:'m8 13 7-7a3 3 0 0 1 4 4L9 20a5 5 0 0 1-7-7L13 2'};
  function icon(name){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',paths[name]);svg.append(path);return svg;}
  function node(tag,className,text){const value=document.createElement(tag);if(className)value.className=className;if(text!==undefined)value.textContent=text;return value;}
  function button(text,action,className='text-button'){const value=node('button',className,text);value.type='button';value.onclick=action;return value;}
  function report(error){$('error-banner').textContent=error.message||String(error);$('error-banner').hidden=false;}
  function clearError(){$('error-banner').hidden=true;}
  function name(id){return id==='user'?'나':state.agents.get(id)?.name||'에이전트';}
  function activeAgents(){return [...state.agents.values()].filter(agent=>!agent.deletedAt);}
  function current(){return state.conversations.get(state.selected);}
  function clock(timestamp){return new Date(timestamp*1000).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});}
  function shortProject(path){return path?.split(/[\\/]/).filter(Boolean).pop()||'프로젝트 미지정';}
  function avatar(label){return node('span','avatar',Array.from(label)[0]||'·');}
  function pendingAttachments(){return attachmentDrafts.get(state.selected)||[];}
  function pendingSkills(){return skillDrafts.get(state.selected)||[];}
  function fileSize(size){return size>=1048576?(size/1048576).toFixed(1)+' MB':Math.max(1,Math.ceil(size/1024))+' KB';}
  function attachmentButton(file){const value=button('',()=>previewAttachment(file),'attachment-chip');value.append(node('strong','',file.name),node('small','',fileSize(file.size||0)));value.title=file.name;return value;}

  let tableEditor=null,previewMedia=null,previewVersion=0;
  function stopPreviewMedia(){if(previewMedia){previewMedia.pause();previewMedia.removeAttribute('src');previewMedia.load();previewMedia=null;}}
  async function canCloseFile(){const current=tableEditor;if(current?.busy())return false;if(current?.beforeClose){const allowed=await current.beforeClose();return allowed&&current===tableEditor;}return !current?.dirty()||confirm('저장하지 않은 파일 편집 내용을 버릴까요?');}
  async function previewAttachment(file){
    if(!await canCloseFile())return;
    stopPreviewMedia();const version=++previewVersion;
    tableEditor=null;previewFileId=file.id;$('file-title').textContent=file.name;$('file-error').textContent='';$('file-preview').replaceChildren(node('p','muted','불러오는 중…'));if(!$('file-dialog').open)showDialog('file-dialog');
    try{const value=await window.room.attachments('preview',{id:file.id});if(previewVersion!==version||previewFileId!==file.id)return;
      if(value.image){const image=node('img','file-image');image.src=value.image;image.alt=value.name;$('file-preview').replaceChildren(image);}
      else if(value.media){const media=node(value.media.kind==='video'?'video':'audio','file-media');media.controls=true;media.preload='metadata';media.setAttribute('aria-label',value.name);media.addEventListener('error',()=>{if(previewMedia===media)$('file-error').textContent='이 파일의 형식을 재생할 수 없거나 파일을 읽을 수 없습니다. 폴더에서 열어보세요.';});previewMedia=media;media.src=value.media.url;$('file-preview').replaceChildren(media,node('p','field-help','재생 버튼을 눌러 확인하세요. 지원 코덱은 파일 형식에 따라 다릅니다.'));if(/\.wav$/i.test(value.name)){tableEditor=window.WorkspaceAudioTrim({id:file.id,media});$('file-preview').append(tableEditor.element);}else if(value.media.kind==='video'){tableEditor=window.WorkspaceVideoTrim({id:file.id,media});$('file-preview').append(tableEditor.element);}}
      else if(value.text!==undefined){if(/\.(csv|tsv|json)$/i.test(value.name)){tableEditor=window.WorkspaceTableEditor({text:value.text,name:value.name,truncated:value.truncated,onExport:data=>api('workspace.table.download',{id:file.id,...data})});$('file-preview').replaceChildren(tableEditor.element);}else $('file-preview').replaceChildren(node('pre','file-text',value.text));if(value.truncated)$('file-preview').append(node('p','field-help','미리보기에는 처음 30,000자만 표시합니다. 전체 내용은 폴더에서 열어보세요.'));}
      else if(/\.xlsx$/i.test(value.name||file.name)){tableEditor=window.WorkspaceSpreadsheetPreview({id:file.id,name:value.name||file.name});$('file-preview').replaceChildren(tableEditor.element);}
      else if(/\.pptx$/i.test(value.name||file.name)){tableEditor=window.WorkspacePresentationPreview({id:file.id});$('file-preview').replaceChildren(tableEditor.element);}
      else if(/\.docx$/i.test(value.name||file.name)){tableEditor=window.WorkspaceOfficeTextPreview({id:file.id});$('file-preview').replaceChildren(tableEditor.element);}
      else if(/\.pdf$/i.test(value.name||file.name)){tableEditor=window.WorkspacePdfTextPreview({id:file.id});$('file-preview').replaceChildren(tableEditor.element);}
      else $('file-preview').replaceChildren(node('p','detail-path',value.path),node('p','muted','이 파일은 폴더에서 열어볼 수 있어요.'));
    }catch(error){if(previewVersion!==version)return;$('file-preview').replaceChildren();$('file-error').textContent=error.message;}
  }

  async function attach(operation){
    const id=state.selected;if(!id||uploads.has(id))return;
    uploads.add(id);renderComposer();
    try{const files=await operation(),previous=attachmentDrafts.get(id)||[],unique=new Map(previous.concat(files).map(file=>[file.id,file]));
      if(unique.size>16)throw new Error('첨부는 최대 16개까지 보낼 수 있습니다.');
      attachmentDrafts.set(id,[...unique.values()]);if(state.selected===id)renderComposer();
    }catch(error){report(error);}finally{uploads.delete(id);renderComposer();}
  }

  const libraryPinnedLabel=node('label','check-row'),libraryPinned=node('input');libraryPinned.type='checkbox';libraryPinned.id='library-pinned-only';libraryPinnedLabel.append(libraryPinned,document.createTextNode('고정한 파일만'));$('library-scope').parentElement.after(libraryPinnedLabel);libraryPinned.onchange=()=>renderLibrary();
  let libraryCursor=null,libraryBusy=false,libraryCount=0,libraryRefreshTimer=null,libraryStarts=[null],libraryIndex=0,libraryPageScope=null;
  const libraryActions=node('div','detail-actions'),libraryRefresh=button('처음부터 새로고침',()=>renderLibrary(),'secondary-button'),libraryMore=button('다음 파일 50개',()=>renderLibrary(true),'secondary-button'),libraryBack=button('이전 파일 50개',()=>renderLibrary(false,true),'secondary-button'),libraryStatus=node('p','field-help');libraryStatus.setAttribute('role','status');libraryActions.append(libraryBack,libraryMore,libraryRefresh);$('library-list').after(libraryActions,libraryStatus);libraryMore.hidden=true;
  function syncLibraryNavigation(){libraryMore.hidden=!libraryCursor;libraryMore.disabled=libraryRefresh.disabled=libraryBusy;libraryBack.disabled=libraryBusy||libraryIndex===0;}
  $('library-dialog').addEventListener('close',()=>{libraryVersion++;clearTimeout(libraryRefreshTimer);libraryBusy=false;libraryCursor=null;libraryStarts=[null];libraryIndex=0;libraryPageScope=null;$('library-list').replaceChildren();$('library-list').removeAttribute('aria-busy');});
  function scheduleLibraryRefresh(){clearTimeout(libraryRefreshTimer);libraryRefreshTimer=setTimeout(()=>{if($('library-dialog').open){if(libraryIndex>0)libraryStatus.textContent='파일 목록이 변경됐습니다. 최신 목록은 처음부터 새로고침으로 확인하세요.';else renderLibrary();}},120);}
  window.addEventListener('workspace:conversation-selected',()=>{if($('library-dialog').open&&$('library-scope').value==='current')renderLibrary();});
  async function renderLibrary(append=false,back=false){
    if(!$('library-dialog').open)return;
    append=append===true;back=back===true;if((append||back)&&libraryBusy||append&&!libraryCursor||back&&libraryIndex===0)return;clearTimeout(libraryRefreshTimer);
    const index=back?libraryIndex-1:append?libraryIndex+1:0,cursor=back?libraryStarts[index]:append?libraryCursor:null,conversationId=$('library-scope').value==='current'?state.selected:null,pageScope=JSON.stringify([$('library-scope').value,conversationId,libraryPinned.checked]);
    const version=++libraryVersion;libraryBusy=true;
    if(libraryPageScope!==pageScope){libraryCursor=null;libraryStarts=[null];libraryIndex=0;libraryCount=0;$('library-list').replaceChildren();}
    syncLibraryNavigation();$('library-list').setAttribute('aria-busy','true');$('library-error').textContent='';libraryStatus.textContent='파일을 불러오는 중…';
    try{
      if($('library-scope').value==='current'&&!conversationId)throw new Error('현재 대화 범위는 대화를 선택한 뒤 조회해주세요.');
      const result=await api('workspace.library.page',{...(conversationId?{conversationId}:{}),pinnedOnly:libraryPinned.checked,...(cursor?{cursor}:{})});if(version!==libraryVersion||!$('library-dialog').open)return;const items=result.items;
      $('library-list').replaceChildren(...items.map(item=>{
        const row=node('div','library-row'),copy=node('div','row-copy');copy.append(attachmentButton(item.attachment),node('small','',(state.conversations.get(item.conversationId)?.title||'대화')+' · '+name(item.senderId)));
        const pin=button(item.pinned?'고정 해제':'고정',async()=>{pin.disabled=true;try{await api('workspace.library.pin',{id:item.id,pinned:!item.pinned});await renderLibrary();}catch(error){$('library-error').textContent=error.message;}finally{pin.disabled=false;}},'secondary-button');pin.setAttribute('aria-pressed',String(!!item.pinned));pin.setAttribute('aria-label',item.attachment.name+' '+(item.pinned?'고정 해제':'고정'));
        const download=button('사본 저장',async()=>{download.disabled=true;try{const result=await api('workspace.file.download',{id:item.attachment.id});if(result.saved)download.textContent='저장됨';}catch(error){$('library-error').textContent=error.message;}finally{download.disabled=false;}},'secondary-button');download.setAttribute('aria-label',item.attachment.name+' 사본 저장');
        const share=button(item.readOnlyShared?'공유받은 파일':'읽기 공유',()=>window.dispatchEvent(new CustomEvent('workspace:file-share-open',{detail:{id:item.id}})),'secondary-button');share.disabled=item.readOnlyShared===true;share.setAttribute('aria-label',item.attachment.name+' 읽기 공유');
        const actions=node('div','detail-actions');actions.append(pin,download,share);row.append(copy,actions);return row;
      }));
      if(!append&&!back)libraryStarts=[null];else libraryStarts[index]=cursor;
      libraryPageScope=pageScope;libraryIndex=index;libraryCount=items.length;libraryCursor=result.nextCursor;libraryStatus.textContent=(index+1)+'페이지 · '+libraryCount+'개 파일 표시'+(libraryCursor?'':' · 마지막 파일입니다.');
      if(!libraryCount)$('library-list').append(node('p','muted',libraryPinned.checked?'이 범위에 고정한 파일이 없습니다.':'이 범위에 저장된 파일이 없습니다.'));
    }catch(error){if(version!==libraryVersion)return;$('library-error').textContent=error.message;libraryStatus.textContent=libraryPageScope===pageScope?'현재 목록과 페이지는 유지했습니다. 다시 시도하거나 새로고침하세요.':'목록을 불러오지 못했습니다. 새로고침으로 다시 시도하세요.';}
    finally{if(version===libraryVersion){libraryBusy=false;syncLibraryNavigation();$('library-list').removeAttribute('aria-busy');}}
  }
  function showDialog(id){$(id).showModal();}
  function setDetail(open){$('detail-pane').hidden=!open;document.querySelector('.workspace-shell').classList.toggle('has-detail',open);$('detail-toggle').setAttribute('aria-expanded',String(open));}
  const narrow=matchMedia('(max-width:600px)');
  function syncSidebar(){const open=document.body.classList.contains('sidebar-open');$('workspace-navigation').inert=narrow.matches&&!open;$('sidebar-toggle').setAttribute('aria-expanded',String(open));$('sidebar-toggle').setAttribute('aria-label',open?'탐색 닫기':'탐색 열기');}
  narrow.addEventListener('change',syncSidebar);syncSidebar();
  function selectedAgent(id){const chat=current();return chat?.kind==='direct'&&chat.members[0]===id;}

  function renderSidebar(){
    const projectKey=value=>value?(/^[a-z]:[\\/]|^\\\\/i.test(value)?value.replace(/\\/g,'/').replace(/\/+$/,'').toLowerCase():value.replace(/\/+$/,'')):'__none__';
    const visible=activeAgents().filter(agent=>!agent.hidden),projects=new Map(activeAgents().map(agent=>[projectKey(agent.projectRoot),agent.projectRoot]));
    const options=JSON.stringify([...projects].sort());if(options!==projectOptions){const all=node('option','','모든 프로젝트');all.value='*';$('agent-project-filter').replaceChildren(all,...[...projects].sort((a,b)=>a[1].localeCompare(b[1])).map(([key,root])=>{const option=node('option','',root?shortProject(root)+' · '+root:'프로젝트 미지정');option.value=key;return option;}));projectOptions=options;}
    if(projectFilter!=='*'&&!projects.has(projectFilter)){projectFilter='*';try{localStorage.setItem('empty-room-project-filter','*');}catch{}}$('agent-project-filter').value=projectFilter;
    const agents=visible.filter(agent=>projectFilter==='*'||projectKey(agent.projectRoot)===projectFilter).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||a.createdAt-b.createdAt);
    $('agent-list').replaceChildren(...agents.map(agent=>{
      const row=button('',()=>openAgentChat(agent).catch(report),'agent-row');row.setAttribute('aria-current',String(selectedAgent(agent.id)));
      const copy=node('span','row-copy');copy.append(node('strong','',agent.name),node('small','',shortProject(agent.projectRoot)));row.append(avatar(agent.name),copy);return row;
    }));
    if(!agents.length)$('agent-list').append(node('p','empty-row',state.agents.size?'표시할 에이전트가 없습니다. 관리에서 숨김 상태를 확인하세요.':'아직 에이전트가 없어요. 역할을 정해 첫 대화를 시작하세요.'));
    const chats=[...state.conversations.values()].filter(chat=>chat.kind==='group'&&!chat.archived&&(projectFilter==='*'||chat.members.some(id=>projectKey(state.agents.get(id)?.projectRoot)===projectFilter))).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.updatedAt-a.updatedAt);
    $('conversation-list').replaceChildren(...chats.map(chat=>{
      const row=button('',()=>select(chat.id).catch(report),'agent-row');row.setAttribute('aria-current',String(chat.id===state.selected));
      const copy=node('span','row-copy');copy.append(node('strong','',chat.title),node('small','',chat.members.map(name).join(' · ')));row.append(avatar(chat.title),copy);if(chat.unread)row.append(node('span','unread',String(chat.unread)));return row;
    }));
    if(!chats.length)$('conversation-list').append(node('p','empty-row','새 대화에서 여러 에이전트를 선택해 그룹을 만드세요.'));
  }

  async function openAgentChat(agent){
    if(!agent.canCommunicate){openChatDialog([agent.id]);return;}
    const chat=await api('workspace.conversation.create',{members:[agent.id]});state.conversations.set(chat.id,chat);await select(chat.id);
  }

  async function select(id,options={}){
    if(state.selected){drafts.set(state.selected,$('message-input').value);composerReplies.set(state.selected,state.reply);scheduleComposer();flushComposer(state.selected);}
    const token=messageLoad.begin(id);state.loading=true;clearError();
    let chat;try{chat=await api('workspace.conversation.page',{id,...(options.anchorId?{anchorId:options.anchorId}:{})});await loadComposer(id);}catch(error){if(messageLoad.isCurrent(token)){state.loading=false;messageLoad.fail(token);syncHistory();throw error;}return;}
    const messages=messageLoad.resolve(token,chat.messages);if(!messages)return;
    if(options.anchorId){const loaded=new Set(chat.messages.map(message=>message.id));for(const id of messages.keys())if(!loaded.has(id))messages.delete(id);}
    state.selected=id;state.loading=false;state.reply=composerReplies.get(id)||null;state.conversations.set(id,chat);
    state.messages=messages;rendered.clear();$('messages').replaceChildren();
    historyCursor=chat.previousCursor;historyAnchor=chat.anchorId;syncHistory();
    $('message-input').value=drafts.get(id)||'';renderHeader();renderSidebar();renderMessages();renderDetails();renderComposer();
    document.body.classList.remove('sidebar-open');syncSidebar();$('conversation-scroll').scrollTop=$('conversation-scroll').scrollHeight;
    try{localStorage.setItem('empty-room-conversation',id);}catch{}
    try{if(!historyAnchor)await api('workspace.conversation.update',{id,markRead:true});}catch(error){if(messageLoad.isCurrent(token))report(new Error('대화는 열었지만 읽음 상태를 저장하지 못했습니다. '+error.message));}
    if(messageLoad.isCurrent(token))$('message-input').focus();
  }

  function renderHeader(){
    syncHistory();
    const chat=current();$('welcome').hidden=!!chat;$('composer-area').hidden=!chat||chat.archived;$('composer').dataset.conversationId=chat?.id||'';
    $('welcome-create').textContent=activeAgents().length?'새 대화 시작':'첫 에이전트 만들기';
    $('conversation-title').textContent=chat?.title||'함께 일할 에이전트';document.title=(chat?.title||'작업실')+' · empty-room';
    const members=chat?.members.map(id=>state.agents.get(id)).filter(Boolean)||[];
    $('conversation-scope').textContent=chat?members.map(agent=>agent.name).join(' · ')+'  /  '+[...new Set(members.map(agent=>shortProject(agent.projectRoot)))].join(', ')+(chat.archived?' · 보관된 기록':''):'대화를 이어가고, 필요한 일을 함께 나눕니다.';
    $('detail-toggle').disabled=!chat;
    window.dispatchEvent(new CustomEvent('workspace:conversation-selected',{detail:chat||null}));
  }

  function renderMessages(changed=null,updateComposer=true){
    const scroll=$('conversation-scroll'),atBottom=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<100;
    const messages=changed||[...state.messages.values()];
    for(const message of messages.sort((a,b)=>a.createdAt-b.createdAt)){
      let entry=rendered.get(message.id);
      if(!entry){
        const root=node('article','message'),heading=node('header','message-heading'),body=node('div','message-body'),attachments=node('div','attachment-list'),meta=node('footer','message-meta');
        root.dataset.messageId=message.id;heading.append(node('strong','',message.teamActor?'팀 · '+message.teamActor.name:name(message.senderId)),node('time','',clock(message.createdAt)));
        if(message.skills?.length)heading.append(node('span','muted','스킬 · '+message.skills.map(skill=>skill.name).join(', ')));
        if(message.retryOf)heading.append(node('span','muted','재시도 요청'));
        const status=node('span','message-status'),duration=node('span','message-duration');meta.append(status,duration,button('답글',()=>{state.reply=message;renderComposer();$('message-input').focus();}),button('복사',()=>navigator.clipboard.writeText(state.messages.get(message.id)?.body||'').catch(report)));
        const reaction=message.senderId!=='user'?button('확인',async()=>{if(reaction.disabled)return;const current=state.messages.get(message.id);if(!current)return;reaction.disabled=true;try{const result=await api('workspace.message.react',{id:message.id,reaction:'확인',selected:!current.reactions?.확인?.includes('user'),expectedRevision:current.reactionRevision??0});const latest=state.messages.get(message.id);if(latest&&(result.reactionRevision??0)>=(latest.reactionRevision??0)){const updated={...latest,reactions:result.reactions,reactionRevision:result.reactionRevision??0};state.messages.set(message.id,updated);renderMessages([updated],false);}}catch(error){report(error);}finally{reaction.disabled=false;}}):null;
        if(reaction)meta.append(reaction);
        root.append(heading,body,attachments,meta);$('messages').append(root);entry={root,body,attachments,status,duration,reaction,lastBody:null,lastAttachments:null};rendered.set(message.id,entry);
        if(message.senderId==='user'){
          entry.retry=button(message.verificationRequest?'검증 재배정 확인':'실패한 대상 다시 시도',async()=>{if(message.verificationRequest){const chat=current();window.WorkspaceVerifications.open(chat.id,{title:chat.title,rootId:message.rootId,memberIds:chat.members,names:Object.fromEntries([...state.agents].map(([id,agent])=>[id,agent.name]))});return;}entry.retry.disabled=true;entry.retryOperation||=crypto.randomUUID();try{await api('workspace.message.retry',{id:message.id,clientOperationId:entry.retryOperation});entry.retry.hidden=true;}catch(error){report(error);}finally{entry.retry.disabled=false;}});
          entry.retry.title='실패하거나 중단된 대상에게 새 요청으로 보냅니다. 현재 스킬 설정을 사용하며 이전 작업이 반복될 수 있습니다.';meta.append(entry.retry);
        }
      }
      entry.root.className='message'+(message.senderId==='user'?' message-user':'')+(message.kind==='handoff'?' message-handoff':'')+(message.kind==='internal'?' message-internal':'');
      renderTimings(entry,message);
      const files=message.attachments||[],fileKey=files.map(file=>file.id).join(':');
      if(entry.lastAttachments!==fileKey){entry.attachments.replaceChildren(...files.map(attachmentButton));entry.attachments.hidden=!files.length;entry.lastAttachments=fileKey;}
      if(message.kind==='tool'){
        entry.body.classList.remove('markdown');
        if(!entry.tool){const details=node('details','tool-record'),summary=node('summary'),output=node('pre','tool-output'),relink=button('보관 다시 연결',async()=>{relink.disabled=true;try{await api('workspace.artifact.relink',{id:message.id});}catch(error){report(error);}finally{relink.disabled=false;}}),manifest=node('div'),manifestText=node('pre','tool-output'),manifestStatus=node('p','field-help');let nextFileOffset=0,currentFileOffset=0,fileRevision=null;
          const loadFiles=async offset=>{if(filesButton.disabled||moreFiles.disabled)return;filesButton.disabled=moreFiles.disabled=previousFiles.disabled=true;try{const page=await api('workspace.tool.files.read',{id:message.id,offset,...(fileRevision?{revision:fileRevision}:{})});if(!details.isConnected)return;manifestText.textContent=page.files.map(file=>file.kind+' · '+file.path).join('\n');fileRevision=page.revision;currentFileOffset=offset;nextFileOffset=page.nextOffset;manifestStatus.textContent='도구에 기록된 파일 '+page.total+'개 중 '+(offset+1)+'~'+(offset+page.files.length)+'번 표시 · 실제 변경 성공 여부는 실행 상태를 확인하세요.';moreFiles.hidden=nextFileOffset===null;previousFiles.hidden=offset===0;manifest.hidden=false;}catch(error){if(details.isConnected)report(error);}finally{filesButton.disabled=moreFiles.disabled=previousFiles.disabled=false;}};
          const filesButton=button('전체 파일 목록',()=>loadFiles(0)),moreFiles=button('다음 파일 50개',()=>loadFiles(nextFileOffset)),previousFiles=button('이전 파일 50개',()=>loadFiles(Math.max(0,currentFileOffset-50)));manifest.hidden=true;manifest.append(manifestStatus,manifestText,previousFiles,moreFiles);details.append(summary,relink,filesButton,manifest,output);entry.body.replaceChildren(details);entry.tool={summary,output,relink,filesButton};}
        entry.tool.filesButton.hidden=!message.details?.fileListAvailable;
        const pendingArtifactCount=message.details?.pendingArtifactCount??message.details?.pendingArtifacts?.length??0;
        entry.tool.relink.hidden=!pendingArtifactCount;
        const resultFiles=message.details?.resultFiles,incomplete=resultFiles?.incomplete===true||resultFiles?.failed>0||pendingArtifactCount>0;
        entry.tool.summary.textContent=(message.details?.title||'도구 실행')+(incomplete?' · 결과 보관 미완료':'')+(message.details?.fileListError?' · 전체 파일 목록 보관 실패':'')+(message.details?.description?' · '+message.details.description:'');
        entry.tool.output.textContent=message.body||'출력 없음';
      }else if(entry.lastBody!==message.body){
        if(message.senderId==='user'||message.kind==='handoff'){entry.body.classList.remove('markdown');entry.body.textContent=message.body||(message.skills?.length?'선택한 스킬 실행':message.attachments?.length?'첨부 자료 전달':'');}
        else {entry.body.classList.add('markdown');entry.body.innerHTML=markdown.render(message.body||'');}
        entry.lastBody=message.body;
      }
      const error=Object.values(message.deliveries||{}).find(delivery=>delivery.error)?.error;
      entry.status.textContent=error||(message.senderId==='user'&&message.cancelledAt&&message.status==='completed'?'후속 작업 중단됨':({queued:'전달 대기',accepted:'전달됨',running:message.senderId==='user'?'진행 중':'작성 중',completed:message.senderId==='user'?'처리 완료':'완료',failed:'실행 실패',interrupted:'중단됨',waiting:'응답 대기'}[message.status]||''));
      entry.status.classList.toggle('message-error',message.status==='failed');
      if(message.reactions?.확인)entry.status.textContent+=' · 확인함';
      if(entry.reaction){const selected=!!message.reactions?.확인?.includes('user');entry.reaction.textContent=selected?'확인 취소':'확인';entry.reaction.setAttribute('aria-pressed',String(selected));}
      if(entry.retry)entry.retry.hidden=current()?.archived||!Object.values(message.deliveries||{}).some(delivery=>['failed','interrupted'].includes(delivery.status));
    }
    if(atBottom)scroll.scrollTop=scroll.scrollHeight;if(updateComposer)renderComposer();updateDurations(changed?.map(message=>message.id));
  }

  function updateDurations(ids=null){
    for(const id of ids||rendered.keys()){const entry=rendered.get(id);if(!entry)continue;const message=state.messages.get(id),deliveries=Object.values(message?.deliveries||{}),starts=deliveries.map(item=>item.startedAt).filter(Number.isFinite);
      entry.duration.hidden=!starts.length;
      if(starts.length){const active=deliveries.some(item=>!item.endedAt),end=active?Date.now()/1000:Math.max(...deliveries.map(item=>item.endedAt||0)),seconds=Math.max(0,Math.floor(end-Math.min(...starts)));
        entry.duration.textContent='작업 시간 · '+(seconds>=60?Math.floor(seconds/60)+'분 ':'')+seconds%60+'초';}
    }
  }
  function renderTimings(entry,message){
    const records=Object.entries(message?.deliveries||{}).filter(([,value])=>value.timing?.version===1&&value.timing.scope==='native-observed'),key=JSON.stringify(records.map(([id,value])=>[id,value.timing]));
    if(entry.timingKey===key)return;entry.timingKey=key;
    if(!records.length){if(entry.timing)entry.timing.hidden=true;return;}
    if(!entry.timing){entry.timing=node('details','tool-record');entry.timing.append(node('summary','','실행 구간'));entry.timingBody=node('div','tool-output');entry.timing.append(entry.timingBody);entry.root.append(entry.timing);}
    entry.timing.hidden=false;entry.timingBody.replaceChildren(node('p','','앱 수신 이후 누적 시간입니다. 준비에는 인증·설정·세션 연결, 요청 응답에는 입력 대기가 포함될 수 있습니다. 화면 반영·서버 내부 처리 시간이나 통신 방식 간 속도 비교가 아닙니다.'));
    const labels={claimedMs:'실행 선점',readyMs:'세션 준비',dispatchMs:'제공자 요청 시작',acceptedMs:'제공자 요청 응답',firstTextMs:'첫 텍스트 관찰',endedMs:'종료 상태 저장 요청'};
    for(const [id,{timing}]of records){const row=node('section');row.append(node('strong','',name(id)+(timing.mode==='steer'?' · 실행 중 추가 입력':'')));const list=node('ul');for(const [stage,label]of Object.entries(labels)){const ms=timing.stages?.[stage];if(Number.isFinite(ms)&&ms>=0)list.append(node('li','',label+' · '+(ms/1000).toLocaleString('ko-KR',{maximumFractionDigits:3})+'초'));}row.append(list);if(timing.mode==='steer')row.append(node('p','','같은 턴에서 추가 입력 이후 관찰한 출력이며, 이 입력에 대한 개별 응답 시간으로 단정할 수 없습니다.'));entry.timingBody.append(row);}
  }
  setInterval(()=>{if(document.visibilityState==='visible')updateDurations();},1000);

  function renderComposer(){
    renderComposerNotice();scheduleComposer();
    $('composer').inert=!!composerRecords.get(state.selected)?.busy;
    const chat=current(),files=pendingAttachments(),skills=pendingSkills(),phases=[...executions.values()].filter(item=>item.conversationId===chat?.id).map(item=>item.status),stopping=phases.includes('stopping')||phases.includes('stop_failed');$('send-message').disabled=!chat||(!$('message-input').value.trim()&&!files.length&&!skills.length)||sending.has(chat?.id)||uploads.has(chat?.id)||stopping;
    if(!composerRecords.get(chat?.id)?.ready||composerRecords.get(chat?.id)?.busy||state.loading)$('send-message').disabled=true;
    const focused=skillChips.contains(document.activeElement)?{id:document.activeElement.id,start:document.activeElement.selectionStart,end:document.activeElement.selectionEnd}:null;
    skillChips.replaceChildren(...skills.map(skill=>{const row=node('div','attachment-draft');row.append(node('span','muted','스킬 · '+skill.name),button('제거',()=>{skillDrafts.set(state.selected,pendingSkills().filter(item=>item.id!==skill.id));renderComposer();}));
      for(const variable of skill.inputVariables||[]){const label=node('label','',variable),input=node('input');input.id='skill-input-'+skill.id+'-'+variable;input.type='text';input.required=true;input.disabled=sending.has(chat?.id);input.maxLength=1000;input.autocomplete='off';input.value=skill.inputValues?.[variable]||'';input.oninput=()=>{skill.inputValues[variable]=input.value;scheduleComposer();};label.append(input);row.append(label);}
      for(const variable of Object.keys(skill.inputValues||{}).filter(variable=>!(skill.inputVariables||[]).includes(variable))){const label=node('label','','현재 선언에서 제거된 변수 · '+variable),input=node('input');input.type='text';input.readOnly=true;input.value=skill.inputValues[variable];label.append(input,button('이 변수 입력 제거',()=>{delete skill.inputValues[variable];renderComposer();}));row.append(label);}
      if(skill.inputVariables?.length)row.append(node('small','field-help','이번 메시지에만 적용합니다. 값은 실행 기록에 저장되므로 비밀번호·인증 값은 입력하지 마세요.'));return row;}));skillChips.hidden=!skills.length;
    if(focused){const input=document.getElementById(focused.id);if(input){input.focus({preventScroll:true});if(typeof focused.start==='number')input.setSelectionRange(focused.start,focused.end);}}
    $('attach-files').disabled=!chat||uploads.has(chat?.id);$('attach-files').title=uploads.has(chat?.id)?'첨부 처리 중…':'파일 첨부';
    $('attachment-drafts').replaceChildren(...files.map(file=>{const row=node('div','attachment-draft');row.append(attachmentButton(file),button('제거',()=>{attachmentDrafts.set(state.selected,pendingAttachments().filter(item=>item.id!==file.id));renderComposer();}));return row;}));$('attachment-drafts').hidden=!files.length;
    const running=phases.some(status=>['starting','running','waiting','stopping','stop_failed'].includes(status))||[...state.messages.values()].some(message=>['queued','accepted','running','waiting'].includes(message.status)||Object.values(message.deliveries||{}).some(item=>['accepted','running','waiting'].includes(item.status)));$('stop-execution').hidden=!running;$('stop-execution').disabled=phases.includes('stopping')&&!phases.includes('stop_failed');$('stop-execution').textContent=phases.includes('stop_failed')?'중단 다시 시도':stopping?'중단 중…':'중단';
    $('composer-target').textContent=chat?'결과 담당 · '+name(chat.resultOwnerId):'';
    $('reply-context').hidden=!state.reply;
    if(state.reply)$('reply-context').replaceChildren(node('span','',name(state.reply.senderId)+'에게 답글 · '+state.reply.body.slice(0,70)),button('취소',()=>{state.reply=null;renderComposer();}));
  }

  function renderDetails(){
    const chat=current();$('detail-content').replaceChildren();if(!chat)return;
    const members=node('section');members.append(node('h3','','참여 에이전트'));
    for(const id of chat.members){const agent=state.agents.get(id);if(!agent)continue;
      const row=node('div','detail-agent'),copy=node('div','row-copy');copy.append(node('strong','',agent.name),node('small','',id===chat.resultOwnerId?'최종 결과 담당':agent.canCommunicate?'사용자 소통 허용':'내부 업무 담당'));row.append(avatar(agent.name),copy,button('편집',()=>openAgentDialog(agent)));members.append(row);
    }
    const project=node('section');project.append(node('h3','','프로젝트'));
    for(const root of [...new Set(chat.members.map(id=>state.agents.get(id)?.projectRoot).filter(Boolean))])project.append(node('p','detail-path',root));
    if(project.children.length===1)project.append(node('p','detail-path','에이전트 설정에서 작업할 폴더를 선택하세요.'));
    const actions=node('section','detail-actions');actions.append(button(chat.pinned?'고정 해제':'대화 고정',()=>api('workspace.conversation.update',{id:chat.id,pinned:!chat.pinned}).catch(report),'secondary-button'),button(chat.archived?'기록 닫기':'대화 보관',async()=>{
      try{if(!chat.archived)await api('workspace.conversation.update',{id:chat.id,archived:true});try{localStorage.removeItem('empty-room-conversation');}catch{}state.selected=null;state.messages.clear();rendered.clear();$('messages').replaceChildren();renderHeader();renderSidebar();setDetail(false);}catch(error){report(error);}
    },'secondary-button'));
    actions.append(button('검증 배정·보고',()=>window.WorkspaceVerifications.open(chat.id,{title:chat.title,memberIds:chat.members,names:Object.fromEntries([...state.agents].map(([id,agent])=>[id,agent.name]))}),'secondary-button'));
    $('detail-content').append(members,project,actions);renderApprovals();
  }

  let approvalClock=null;
  function updateApprovalClock(){
    for(const label of $('approval-list').querySelectorAll('[data-approval-deadline]')){
      const remaining=Math.min(Number(label.dataset.approvalDeadline)-Date.now(),Number(label.dataset.approvalRemainingDeadline)-performance.now()),seconds=Math.max(0,Math.ceil(remaining/1000));
      const text=seconds?'남은 응답 시간 '+String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')+' · 만료 시 자동 승인하지 않습니다.':'응답 기한이 지났습니다. 만료 상태를 확인하는 중…';
      if(label.textContent!==text)label.textContent=text;
    }
  }
  function refreshApprovalClock(){clearInterval(approvalClock);approvalClock=null;updateApprovalClock();if(!document.hidden&&$('approval-list').querySelector('[data-approval-deadline]'))approvalClock=setInterval(updateApprovalClock,1000);}
  document.addEventListener('visibilitychange',refreshApprovalClock);window.addEventListener('pageshow',refreshApprovalClock);window.addEventListener('pagehide',()=>{clearInterval(approvalClock);approvalClock=null;});

  function renderApprovals(){
    const items=[...state.approvals.values()].filter(item=>item.conversationId===state.selected);
    const cards=items.map(item=>{
      if(approvalCards.has(item.id))return approvalCards.get(item.id);
      const card=node('section','approval-card');card.append(node('strong','',name(item.agentId)+'의 확인 요청'));
      if(item.method==='item/tool/requestUserInput'&&item.params?.isBlocking===false)card.append(node('p','field-help','이 질문에 답하는 동안에도 에이전트 작업은 계속됩니다.'));
      const deadline=node('p','field-help','응답을 기다리는 중입니다. 만료되면 승인이나 기본 답변 없이 요청을 닫습니다.');
      if(Number.isSafeInteger(item.expiresAt)&&item.expiresAt>0&&item.expiresAt<=8640000000000000){deadline.dataset.approvalDeadline=String(item.expiresAt);deadline.dataset.approvalRemainingDeadline=String(performance.now()+Math.min(600000,Math.max(0,item.expiresAt-Date.now())));deadline.setAttribute('role','timer');deadline.setAttribute('aria-live','off');deadline.setAttribute('aria-label','응답 기한 '+new Date(item.expiresAt).toLocaleString('ko-KR'));}card.append(deadline);
      if(item.method==='workspace/browser/handoff'){
        const help=node('p','field-help','브라우저에서 로그인이나 직접 입력을 마친 뒤 재개하세요. 이 응답은 외부 전송·구매·게시 승인이 아닙니다.'),error=node('p','form-error'),actions=node('div','detail-actions');error.setAttribute('role','alert');
        const answer=async action=>{for(const control of actions.querySelectorAll('button'))control.disabled=true;error.textContent='';try{await api('workspace.approval.resolve',{id:item.id,action});}catch(reason){error.textContent=reason.message;}finally{for(const control of actions.querySelectorAll('button'))control.disabled=false;}};
        actions.append(button('브라우저 작업 공간',()=>window.dispatchEvent(new Event('workspace:browser-open')),'secondary-button'),button('완료하고 재개',()=>answer('resume'),'primary-button'),button('직접 조작 취소',()=>answer('cancel'),'secondary-button'));card.append(help,actions,error);
      }else if(item.method==='item/tool/requestUserInput'){
        card.append(window.WorkspaceQuestionForm(item,answers=>api('workspace.approval.resolve',{id:item.id,answers})));
      }else if(item.method==='item/permissions/requestApproval'){
        card.append(window.WorkspacePermissionForm(item,answer=>api('workspace.approval.resolve',{id:item.id,...answer})));
      }else if(item.method==='mcpServer/elicitation/request'){
        card.append(window.WorkspaceElicitationForm(item,answer=>api('workspace.approval.resolve',{id:item.id,...answer}),()=>api('workspace.approval.open',{id:item.id})));
      }else{
        card.append(window.WorkspaceApprovalForm(item,approved=>api('workspace.approval.resolve',{id:item.id,approved})));
      }
      approvalCards.set(item.id,card);return card;
    });
    for(const [id]of approvalCards)if(!state.approvals.has(id))approvalCards.delete(id);
    for(const child of [...$('approval-list').children])if(!cards.includes(child))child.remove();
    for(const card of cards)if(card.parentElement!==$('approval-list'))$('approval-list').append(card);
    refreshApprovalClock();
    if(!items.length)$('approval-list').append(node('p','detail-path','대기 중인 요청이 없습니다.'));
  }

  function openAgentDialog(agent,{copy=false}={}){
    agentCopyNote.hidden=!copy;
    $('agent-form').reset();$('agent-error').textContent='';$('agent-id').value=agent?.id||'';$('agent-dialog-title').textContent=agent?.id?'에이전트 편집':'새 에이전트';
    $('agent-name').value=agent?.name||'';$('agent-instructions').value=agent?.instructions||'';$('agent-project').value=agent?.projectRoot||'';$('agent-model').value=agent?.model||'';$('agent-communicate').checked=agent?.canCommunicate!==false;
    const provider=agent?.provider||'codex';if(![...$('agent-provider').options].some(option=>option.value===provider)){const option=node('option','',provider+' · 실행 연결 준비 중');option.value=provider;$('agent-provider').append(option);}$('agent-provider').value=provider;
    showDialog('agent-dialog');
    window.dispatchEvent(new CustomEvent('workspace:agent-editor',{detail:agent||null}));
  }
  function updateOwner(){
    const selected=[...$('chat-members').querySelectorAll('input:checked')].map(input=>input.value),previous=$('chat-owner').value;
    $('chat-owner').replaceChildren(...selected.filter(id=>state.agents.get(id).canCommunicate).map(id=>{const option=node('option','',name(id));option.value=id;return option;}));
    if(selected.includes(previous))$('chat-owner').value=previous;
  }
  function openChatDialog(selected=[]){
    if(!activeAgents().length){openAgentDialog();return;}
    $('chat-form').reset();$('chat-error').textContent='';$('chat-members').replaceChildren(node('legend','','함께할 에이전트 · 최대 6명'));
    for(const agent of activeAgents()){const label=node('label','check-row'),input=node('input');input.type='checkbox';input.value=agent.id;input.checked=selected.includes(agent.id);input.onchange=updateOwner;label.append(input,node('span','',agent.name));$('chat-members').append(label);}
    updateOwner();showDialog('chat-dialog');
  }

  async function refreshProvider(){
    const current=++providerVersion;
    try{const result=await api('workspace.provider.status');if(current!==providerVersion)return;provider=result;$('provider-label').textContent=provider.signedIn?'Codex · 구독 연결됨':'Codex · 로그인 필요';$('connection-dot').classList.toggle('connected',provider.signedIn);}catch(error){if(current!==providerVersion)return;provider=null;$('provider-label').textContent='Codex · 연결 확인 필요';$('connection-dot').classList.remove('connected');}
  }
  $('new-chat').append(icon('add'));$('send-message').append(icon('send'));$('detail-toggle').append(icon('detail'));$('sidebar-toggle').append(icon('menu'));$('detail-close').append(icon('close'));
  $('attach-files').append(icon('attach'));
  for(const close of document.querySelectorAll('[data-close]')){if(close.classList.contains('icon-button'))close.append(icon('close'));close.onclick=async()=>{if(close.dataset.close!=='file-dialog'||await canCloseFile())$(close.dataset.close).close();};}
  $('file-dialog').addEventListener('cancel',async event=>{event.preventDefault();if(await canCloseFile())$('file-dialog').close();});
  $('file-dialog').addEventListener('close',()=>{stopPreviewMedia();previewVersion++;tableEditor=null;previewFileId=null;$('file-preview').replaceChildren();});
  window.addEventListener('beforeunload',event=>{if(tableEditor&&(tableEditor.dirty()||tableEditor.busy())){event.preventDefault();event.returnValue='';}});
  $('new-chat').onclick=()=>openChatDialog();$('new-agent').onclick=()=>openAgentDialog();$('welcome-create').onclick=()=>activeAgents().length?openChatDialog():openAgentDialog();
  $('agent-project-filter').onchange=()=>{projectFilter=$('agent-project-filter').value;try{localStorage.setItem('empty-room-project-filter',projectFilter);}catch{}renderSidebar();};
  $('detail-toggle').onclick=()=>setDetail($('detail-pane').hidden);$('detail-close').onclick=()=>setDetail(false);$('sidebar-toggle').onclick=()=>{document.body.classList.toggle('sidebar-open');syncSidebar();};
  $('agent-project-choose').onclick=async()=>{try{const root=await window.room.chooseProject();if(root)$('agent-project').value=root;}catch(error){$('agent-error').textContent=error.message;}};
  $('agent-form').onsubmit=async event=>{
    event.preventDefault();const submit=event.submitter;submit.disabled=true;
    try{const agent=await api('workspace.agent.save',{id:$('agent-id').value||undefined,name:$('agent-name').value,instructions:$('agent-instructions').value,projectRoot:$('agent-project').value,model:$('agent-model').value,effort:$('agent-effort')?.value||'',provider:$('agent-provider').value,canCommunicate:$('agent-communicate').checked,shellTools:$('agent-shell-tools')?.checked!==false,requestPermissions:$('agent-provider').value==='codex'&&!!$('agent-permissions')?.checked});state.agents.set(agent.id,agent);$('agent-dialog').close();renderSidebar();renderDetails();if(!current()&&agent.canCommunicate)await openAgentChat(agent);}catch(error){$('agent-error').textContent=error.message;}finally{submit.disabled=false;}
  };
  $('chat-form').onsubmit=async event=>{event.preventDefault();event.submitter.disabled=true;try{const members=[...$('chat-members').querySelectorAll('input:checked')].map(input=>input.value),chat=await api('workspace.conversation.create',{title:$('chat-name').value,members,resultOwnerId:$('chat-owner').value});state.conversations.set(chat.id,chat);$('chat-dialog').close();await select(chat.id);}catch(error){$('chat-error').textContent=error.message;}finally{event.submitter.disabled=false;}};
  $('message-input').oninput=renderComposer;
  $('attach-files').onclick=()=>attach(()=>window.room.attachments('choose'));
  $('file-reveal').onclick=()=>window.room.attachments('reveal',{id:previewFileId}).catch(error=>{$('file-error').textContent=error.message;});
  $('library-open').onclick=()=>{showDialog('library-dialog');renderLibrary();};$('library-scope').onchange=()=>renderLibrary();
  $('message-input').addEventListener('paste',event=>{
    const image=[...event.clipboardData.items].find(item=>item.kind==='file'&&item.type.startsWith('image/'));
    if(image){event.preventDefault();attach(async()=>[await window.room.attachments('image',{bytes:new Uint8Array(await image.getAsFile().arrayBuffer())})]);return;}
    const text=event.clipboardData.getData('text/plain');
    if(text.length>4000){event.preventDefault();attach(async()=>[await window.room.attachments('text',{text})]);}
  });
  $('composer-area').addEventListener('dragover',event=>{event.preventDefault();$('composer').classList.add('drag-over');});
  $('composer-area').addEventListener('dragleave',event=>{if(!$('composer-area').contains(event.relatedTarget))$('composer').classList.remove('drag-over');});
  $('composer-area').addEventListener('drop',event=>{event.preventDefault();$('composer').classList.remove('drag-over');const files=[...event.dataTransfer.files];if(files.length)attach(()=>window.room.attachDroppedFiles(files));});
  $('message-input').onkeydown=event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();if(!$('send-message').disabled)$('composer').requestSubmit();}};
  $('composer').onsubmit=async event=>{
    event.preventDefault();const chat=current(),body=$('message-input').value.trim(),files=[...pendingAttachments()],skills=[...pendingSkills()],reply=state.reply;if(!chat||(!body&&!files.length&&!skills.length)||sending.has(chat.id)||uploads.has(chat.id))return;
    const targets=messageTargets(chat,body,reply);
    sending.add(chat.id);renderComposer();
    try{
      if(!composerRecords.get(chat.id)?.ready||composerRecords.get(chat.id)?.busy||state.loading)return;
      if(!await flushComposer(chat.id))throw new Error('작성 초안을 보관하지 못했습니다. 입력을 유지합니다. 보관 상태를 다시 확인해주세요.');
      const payload={conversationId:chat.id,body,targets,replyTo:reply?.id,attachments:files.map(file=>file.id),skillIds:skills.map(skill=>skill.id),skillInputs:Object.fromEntries(skills.map(skill=>[skill.id,Object.fromEntries(Object.entries(skill.inputValues||{}).sort(([a],[b])=>a.localeCompare(b)))]))};
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload))),signature=Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join(''),storageKey='empty-room-send-operation:'+chat.id;
      let operation=sendOperations.get(chat.id);
      if(!operation){try{const saved=JSON.parse(sessionStorage.getItem(storageKey));if(/^[a-f0-9]{64}$/.test(saved?.signature)&&typeof saved.operationId==='string'&&/^[a-f0-9-]{36}$/.test(saved.operationId))operation=saved;}catch{}}
      if(operation&&operation.signature!==signature&&!confirm('이전 전송의 응답을 확인하지 못했습니다. 이미 전달됐을 수 있으니 대화 기록을 확인해주세요. 변경한 내용을 별도 메시지로 보낼까요?'))return;
      const retrying=operation?.signature===signature;
      if(!retrying)operation={signature,operationId:crypto.randomUUID()};
      sendOperations.set(chat.id,operation);try{sessionStorage.setItem(storageKey,JSON.stringify(operation));}catch{}
      const receipt=retrying?await api('workspace.message.receipt',{conversationId:chat.id,clientOperationId:operation.operationId,resume:true}):null;
      const message=receipt||await api('workspace.message.send',{...payload,clientOperationId:operation.operationId});
      const sent=new Set(files.map(file=>file.id));attachmentDrafts.set(chat.id,(attachmentDrafts.get(chat.id)||[]).filter(file=>!sent.has(file.id)));
      const sentSkills=new Set(skills.map(skill=>skill.id));skillDrafts.set(chat.id,(skillDrafts.get(chat.id)||[]).filter(skill=>!sentSkills.has(skill.id)));
      if(state.selected===chat.id){state.messages.set(message.id,message);if($('message-input').value.trim()===body)$('message-input').value='';if(state.reply===reply)state.reply=null;drafts.set(chat.id,$('message-input').value);composerReplies.set(chat.id,state.reply);renderMessages([message]);$('message-input').focus();}
      else{if((drafts.get(chat.id)||'').trim()===body)drafts.delete(chat.id);if(composerReplies.get(chat.id)===reply)composerReplies.delete(chat.id);}
      const record=composerRecords.get(chat.id);record.latest=composerSnapshot(chat.id);
      if(await flushComposer(chat.id)){sendOperations.delete(chat.id);try{const saved=JSON.parse(sessionStorage.getItem(storageKey));if(saved?.operationId===operation.operationId)sessionStorage.removeItem(storageKey);}catch{}}
      else report(new Error('메시지는 전달됐지만 보관 초안을 정리하지 못했습니다. 전송 ID를 유지합니다. 초안 복구 후 다시 보내면 기존 전달 결과를 먼저 확인합니다.'));
      if(historyAnchor&&state.selected===chat.id)await select(chat.id);
    }catch(error){report(error);}finally{sending.delete(chat.id);renderComposer();}
  };
  $('stop-execution').onclick=()=>api('workspace.execution.stop',{conversationId:state.selected}).catch(report);
  $('provider-open').onclick=async()=>{try{await refreshProvider();if(!provider?.signedIn){await api('workspace.provider.login');$('provider-label').textContent='브라우저에서 로그인해주세요';}}catch(error){report(error);}};
  $('legacy-open').onclick=()=>api('workspace.legacy.open').catch(report);
  function theme(value){document.documentElement.dataset.theme=value;try{localStorage.setItem('empty-room-theme',value);}catch{}$('theme-toggle').textContent=value==='light'?'다크 모드':'라이트 모드';window.room.appearance({background:value==='light'?'#f7f7f7':'#111111',foreground:value==='light'?'#202020':'#eeeeee'}).catch(()=>{});}
  $('theme-toggle').onclick=()=>theme(document.documentElement.dataset.theme==='light'?'dark':'light');
  $('search-open').onclick=()=>{showDialog('search-dialog');$('search-input').focus();};
  $('search-input').oninput=async()=>{const version=++searchVersion,query=$('search-input').value.trim();$('search-results').replaceChildren();if(!query)return;
    try{const result=await api('workspace.search',{query});if(version!==searchVersion)return;
      for(const agent of result.agents)$('search-results').append(button(agent.name,()=>{$('search-dialog').close();openAgentChat(agent).catch(report);},'search-result'));
      for(const item of result.files||[]){const row=button('',()=>{$('search-dialog').close();previewAttachment(item.attachment);},'search-result');row.append(node('small','',(state.conversations.get(item.conversationId)?.title||'대화')+' · 산출물'),node('span','',item.attachment.name));$('search-results').append(row);}
      for(const item of result.documents||[]){const row=button('',()=>{$('search-dialog').close();window.dispatchEvent(new CustomEvent('workspace:open-document',{detail:{id:item.id}}));},'search-result');row.append(node('small','',(state.conversations.get(item.conversationId)?.title||'대화')+' · 문서'),node('span','',item.title),node('small','',item.excerpt));$('search-results').append(row);}
      for(const message of result.messages){const row=button('',()=>{$('search-dialog').close();select(message.conversationId,{anchorId:message.id}).then(()=>rendered.get(message.id)?.root.scrollIntoView({block:'center'})).catch(report);},'search-result');row.append(node('small','',(state.conversations.get(message.conversationId)?.title||'대화')+' · '+name(message.senderId)),node('span','',message.kind==='tool'?(message.details?.title||'도구 실행')+(message.details?.description?' · '+message.details.description:''):message.body||'첨부 자료'),...((message.attachments||[]).length?[node('small','',message.attachments.map(file=>file.name).join(' · '))]:[]));$('search-results').append(row);}
      if(!result.agents.length&&!result.messages.length&&!result.files?.length&&!result.documents?.length)$('search-results').append(node('p','muted','검색 결과가 없습니다.'));
    }catch(error){report(error);}
  };
  $('messages').addEventListener('click',event=>{const link=event.target.closest('a');if(link){event.preventDefault();api('workspace.link.open',{url:link.href}).catch(report);}});
  window.addEventListener('workspace:prepare-close',event=>event.detail.waitUntil((async()=>{
    if(sending.size||uploads.size)throw new Error('메시지 전송 또는 첨부 등록이 진행 중입니다. 완료 후 다시 종료해주세요.');
    scheduleComposer();
    for(const [id,record]of composerRecords){
      if(record.busy)throw new Error('작성 초안 복구를 처리 중입니다. 완료 후 다시 종료해주세요.');
      if(!record.ready){if(record.error||composerSnapshot(id))throw new Error('작성 초안의 보관/복구 상태를 확인해주세요. 현재 입력을 유지합니다.');continue;}
      if(!await flushComposer(id))throw new Error('대화 작성 초안을 보관하지 못했습니다.');
    }
  })()));
  window.addEventListener('beforeunload',event=>{
    if(window.WorkspaceClosePreparation?.approved)return;
    const dirty=sending.size||uploads.size||[...composerRecords].some(([id,record])=>{const draft=composerSnapshot(id);return record.busy||record.ready&&JSON.stringify(draft)!==record.persisted||!record.ready&&!!draft;});
    if(dirty){event.preventDefault();event.returnValue='';}
  });
  window.addEventListener('workspace:open-conversation',event=>{if(typeof event.detail==='string'&&state.conversations.has(event.detail))select(event.detail).catch(report);});
  window.addEventListener('workspace:open-message',async event=>{
    const target=event.detail;if(typeof target?.conversationId!=='string'||typeof target.messageId!=='string')return;
    try{await select(target.conversationId,{anchorId:target.messageId});if(state.selected!==target.conversationId)return;const entry=rendered.get(target.messageId);if(!entry)throw new Error('원래 요청 메시지를 찾을 수 없습니다. 대화와 검증 기록은 유지됩니다.');entry.root.tabIndex=-1;entry.root.focus({preventScroll:true});entry.root.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});}
    catch(error){report(new Error('원래 요청으로 이동하지 못했습니다. '+(error.message||String(error))));}
  });
  window.addEventListener('workspace:copy-agent',event=>{const source=state.agents.get(event.detail);if(!source)return;const profile=Object.fromEntries(['instructions','projectRoot','provider','model','effort','canCommunicate','requestPermissions','shellTools'].map(key=>[key,source[key]]));profile.name=source.name.slice(0,76)+' 복사';openAgentDialog(profile,{copy:true});$('agent-dialog-title').textContent='설정을 복사해 새 에이전트 만들기';});
  window.addEventListener('workspace:template-agent',event=>{const item=event.detail;if(!item?.settings)return;const profile=Object.fromEntries(['instructions','projectRoot','provider','model','effort','canCommunicate','requestPermissions','shellTools'].map(key=>[key,item.settings[key]]));profile.name=item.settings.name;openAgentDialog(profile,{copy:true});$('agent-dialog-title').textContent='템플릿으로 새 에이전트 만들기';});
  window.addEventListener('workspace:edit-agent',event=>{if(typeof event.detail==='string'&&state.agents.has(event.detail))openAgentDialog(state.agents.get(event.detail));});
  window.addEventListener('workspace:voice-attach',event=>{const value=event.detail;if(value.conversationId!==state.selected||!current()||current().archived||pendingAttachments().length>=16)return;attachmentDrafts.set(state.selected,[...pendingAttachments(),value.file]);value.accepted=true;renderComposer();});
  window.addEventListener('workspace:voice-text',event=>{const value=event.detail,record=composerRecords.get(state.selected);if(value?.conversationId!==state.selected||!current()||current().archived||!record?.ready||record.busy||state.loading||sending.has(state.selected)||uploads.has(state.selected)||typeof value.text!=='string'||value.text.length>20000)return;const input=$('message-input'),next=input.value+(input.value?'\n':'')+value.text;if(input.maxLength>=0&&next.length>input.maxLength){value.error='작성창의 최대 '+input.maxLength+'자를 넘습니다. 전사문을 나눠서 넣으세요.';return;}input.value=next;drafts.set(state.selected,input.value);value.accepted=true;renderComposer();scheduleComposer();});
  window.addEventListener('workspace:skill-selected',event=>{const skill=event.detail;if(!current()||typeof skill?.id!=='string'||typeof skill?.name!=='string')return;const selected=pendingSkills();if(selected.some(item=>item.id===skill.id))return;if(selected.length>=3){report(new Error('스킬은 최대 3개 선택해주세요.'));return;}const inputVariables=Array.isArray(skill.inputVariables)?skill.inputVariables.filter(value=>typeof value==='string'&&/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(value)).slice(0,10):[];skillDrafts.set(state.selected,[...selected,{id:skill.id,name:skill.name,inputVariables,inputValues:{}}]);renderComposer();if(inputVariables.length)document.getElementById('skill-input-'+skill.id+'-'+inputVariables[0])?.focus();else $('message-input').focus();});
  document.addEventListener('keydown',event=>{if(!(event.ctrlKey||event.metaKey))return;if(event.key.toLowerCase()==='k'){event.preventDefault();$('search-open').click();}if(event.key.toLowerCase()==='n'){event.preventDefault();openChatDialog();}});
  window.room.subscribe(event=>{
    if(event.type==='workspace.skill.deleted'){for(const [id,items]of skillDrafts)skillDrafts.set(id,items.map(item=>item.id===event.id&&!item.unavailable?{...item,name:'삭제된 스킬 · '+item.name,unavailable:true}:item));renderComposer();}
    if(event.type==='workspace.updated'){
      if(event.kind==='message')messageLoad.record(event.item);
      if(event.kind==='agent'){state.agents.set(event.item.id,event.item);renderSidebar();renderHeader();renderDetails();}
      if(event.kind==='conversation'){
        state.conversations.set(event.item.id,event.item);renderSidebar();
        if(event.item.id===state.selected&&!historyAnchor&&event.item.unread&&document.visibilityState==='visible'&&!markingRead.has(event.item.id)){
          const id=event.item.id;markingRead.add(id);api('workspace.conversation.update',{id,markRead:true}).catch(report).finally(()=>markingRead.delete(id));
        }
      }
      if(event.kind==='message'&&event.item.conversationId===state.selected){const previous=state.messages.get(event.item.id);if(!historyAnchor||previous){state.messages.set(event.item.id,event.item);renderMessages([event.item],!previous||previous.status!==event.item.status||JSON.stringify(previous.deliveries)!==JSON.stringify(event.item.deliveries));}else historyStatus.textContent='이후 기록이 갱신됐습니다. 최근 메시지에서 확인하세요.';}
      if(['artifact','library_pin','file_share','conversation'].includes(event.kind)&&$('library-dialog').open)scheduleLibraryRefresh();
    }
    if(event.type==='workspace.approval'){approvalVersion++;state.approvals.set(event.id,event);if(event.conversationId===state.selected){setDetail(true);renderApprovals();}}
    if(event.type==='workspace.approval.resolved'){approvalVersion++;state.approvals.delete(event.id);renderApprovals();}
    if(event.type==='workspace.execution'){executionVersion++;executions.set(event.conversationId+':'+event.agentId,event);renderComposer();}
    if(event.type==='workspace.provider'){if(event.connected===false){providerVersion++;provider=null;$('provider-label').textContent='Codex · 연결 끊김';$('connection-dot').classList.remove('connected');}else refreshProvider();}
    if(event.type==='workspace.error')report(event.message);
  });
  (async()=>{
    try{let saved;try{saved=localStorage.getItem('empty-room-theme');}catch{}theme(saved==='dark'?'dark':'light');
      const snapshot=await api('workspace.snapshot');state.agents=new Map(snapshot.agents.map(agent=>[agent.id,agent]));state.conversations=new Map(snapshot.conversations.map(chat=>[chat.id,chat]));renderSidebar();renderHeader();
      let selected;try{selected=localStorage.getItem('empty-room-conversation');}catch{}
      if(selected&&state.conversations.has(selected))await select(selected);
      let version,pending;
      do{version=approvalVersion;pending=await api('workspace.approval.list');}while(version!==approvalVersion);
      state.approvals=new Map(pending.map(item=>[item.id,item]));renderApprovals();
      if(pending.some(item=>item.conversationId===state.selected))setDetail(true);
      let activeVersion,active;
      do{activeVersion=executionVersion;active=await api('workspace.execution.list');}while(activeVersion!==executionVersion);
      executions.clear();for(const item of active)executions.set(item.conversationId+':'+item.agentId,item);renderComposer();
      refreshProvider();
    }catch(error){report(error);}
  })();
})();
