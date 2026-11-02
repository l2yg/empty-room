(() => {
  const $ = id => document.getElementById(id);
  const api = (action, params = {}) => window.room.request('workspace.document.' + action, params);
  function node(tag, className, text) { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; }
  function button(text, action, className = 'secondary-button') { const el = node('button', className, text); el.type = 'button'; el.onclick = action; return el; }
  function label(text, input) { const el = node('label', '', text); el.append(input); return el; }
  const launch = button('문서', open, 'sidebar-link'); launch.id = 'documents-open'; $('library-open').before(launch);
  const dialog = node('dialog', 'documents-dialog'); dialog.id = 'documents-dialog'; dialog.setAttribute('aria-labelledby', 'documents-title');
  const content = node('div', 'dialog-form'), heading = node('div', 'dialog-heading'), title = node('h2', '', '문서'); title.id = 'documents-title';
  const close = button('닫기', requestClose); heading.append(title, close);
  const scope = node('select'); scope.id = 'documents-conversation';
  const layout = node('div', 'documents-layout'), sidebar = node('div', 'documents-sidebar'), list = node('nav', 'documents-list'); list.setAttribute('aria-label', '문서 목록');
  const create = button('새 문서', () => { if (canLeave()) show(null); }); create.id = 'document-create';
  const query = node('input'); query.id = 'document-search'; query.type = 'search'; query.maxLength = 500; query.placeholder = '이름·본문 검색';
  const pending = node('nav', 'documents-list'); pending.setAttribute('aria-label', '검토할 문서 초안');
  const pageNavigation=node('div','detail-actions'),pageStatus=node('p','field-help'),previousPage=button('이전 50개',()=>refreshList(Math.max(0,listOffset-50))),nextPage=button('다음 50개',()=>{if(listNext!==null)refreshList(listNext);}),firstPage=button('처음부터 새로고침',()=>refreshList());pageStatus.setAttribute('role','status');pageNavigation.append(previousPage,nextPage,firstPage);
  const pinnedOnly=node('input');pinnedOnly.type='checkbox';pinnedOnly.id='documents-pinned-only';const pinnedLabel=label('고정한 문서만',pinnedOnly);pinnedLabel.className='check-row';sidebar.append(create, label('문서 검색', query),pinnedLabel, pending, list,pageNavigation,pageStatus);pinnedOnly.onchange=()=>refreshList();
  const editor = node('form', 'document-editor'); editor.hidden = true;
  const name = node('input'); name.id = 'document-name'; name.required = true; name.maxLength = 200;
  const body = node('textarea'); body.id = 'document-body'; body.maxLength = 200000; body.rows = 14; body.spellcheck = false;
  const bodyLabel = label('본문 · Markdown 지원', body), preview = node('div', 'document-preview markdown'); preview.hidden = true;
  const status = node('p', 'document-status'); status.id = 'document-status'; status.setAttribute('role', 'status');
  const save = node('button', 'primary-button', '저장'); save.id = 'document-save'; save.type = 'submit';
  const previewButton = button('미리보기', togglePreview), historyButton = button('버전 기록', loadHistory), remove = button('삭제', deleteDocument);
  const reject = button('초안 거절', rejectProposal); reject.id = 'document-reject-proposal'; reject.hidden = true;
  const exportButton=button('저장본 내보내기',exportSaved);exportButton.id='document-export';exportButton.title='저장된 현재 버전을 Markdown 파일로 내보냅니다. 변경 중인 내용은 먼저 저장하세요.';
  const toolbar = node('div', 'document-toolbar'); toolbar.append(status, previewButton, historyButton,exportButton, reject, remove, save);
  const sharePanel=node('section','document-history'),shareTargets=node('select'),shareList=node('div');sharePanel.hidden=true;
  const shareButton=button('읽기 공유',async()=>{sharePanel.hidden=!sharePanel.hidden;if(!sharePanel.hidden)await loadShares();}),grantShare=button('선택한 대화에 공유',()=>changeShare(shareTargets.value,true));toolbar.append(shareButton);
  sharePanel.append(node('h3','','다른 대화에 최신 문서 읽기 공유'),node('p','field-help','이후 저장한 내용도 공유됩니다. 대상 대화의 에이전트는 최신 본문만 읽을 수 있고 원본을 수정할 수 없습니다. 회수해도 이미 읽은 내용이나 대화 기록은 지워지지 않습니다.'),label('공유 대상 대화',shareTargets),grantShare,shareList);
  const shareAudit=node('details'),shareAuditList=node('div');shareAudit.append(node('summary','','공유 변경 기록 · 최근 50개'),node('p','field-help','이 앱의 사용자 조작 기록입니다. 별도 사용자 인증·서명된 감사 기록은 아니며 문서를 삭제하면 함께 삭제됩니다.'),shareAuditList);sharePanel.append(shareAudit);
  const history = node('section', 'document-history'); history.hidden = true; history.setAttribute('aria-label', '문서 버전 기록');
  const versionSelect = node('select'); versionSelect.id = 'document-revision';
  const versionBody = node('pre'), versionTitle = node('h3'), restore = button('이 버전 복원', restoreVersion); restore.id = 'document-restore';
  history.append(label('이전 버전 · 최근 20개', versionSelect), versionTitle, versionBody, restore);
  const conflict = node('section', 'document-conflict'); conflict.hidden = true; conflict.setAttribute('aria-label', '저장 충돌');
  const conflictText = node('p', 'field-help'), latestTitle = node('h3'), latestBody = node('pre');
  const reload = button('최신 내용 불러오기', () => { if (canLeave()) loadDocument(record.id); });
  const copy = button('내 초안을 새 문서로 저장', () => saveDocument(true));
  conflict.append(conflictText, latestTitle, latestBody, reload, copy);
  const error = node('p', 'form-error'); error.id = 'documents-error'; error.setAttribute('role', 'alert');
  const empty = node('p', 'detail-path', '문서를 선택하거나 새 문서를 만드세요. 저장한 문서는 이 대화에 보관됩니다.');
  editor.append(label('문서 이름', name), bodyLabel, preview, toolbar, sharePanel, history, conflict);
  const main = node('div'); main.append(empty, editor); layout.append(sidebar, main); content.append(heading, label('대화', scope), layout, error); dialog.append(content); document.body.append(dialog);
  const markdown = window.markdownit({ html: false, linkify: true, breaks: true });
  let conversations = [], conversationId = '', record = null, baseline = null, proposal = null, busy = false, epoch = 0, listing = 0, historyEpoch = 0, chosenVersion = null, deleted = false;
  let listOffset=0,listNext=null,listBusy=false,listSignature=null,listSnapshot=null;
  function dirty() { return baseline && (name.value !== baseline.title || body.value !== baseline.body); }
  function archived() { return conversations.find(item => item.id === conversationId)?.archived === true; }
  function canLeave() { return !busy && (!dirty() || confirm('저장하지 않은 변경을 버릴까요?')); }
  function requestClose() { if (canLeave()) dialog.close(); }
  function update() {
    pageNavigation.hidden=!conversationId;previousPage.disabled=busy||listBusy||listOffset===0;nextPage.disabled=firstPage.disabled=busy||listBusy;nextPage.hidden=listNext===null;
    const readonly = archived() || deleted || record?.readOnlyShared===true;
    name.readOnly = body.readOnly = readonly; name.disabled = body.disabled = busy;
    save.disabled = busy || readonly || (!dirty() && !proposal) || !name.value.trim();
    save.textContent = proposal ? '검토한 내용 저장' : '저장'; reject.hidden = !proposal; reject.disabled = busy;
    create.disabled = busy || !conversationId || archived(); scope.disabled = close.disabled = busy;
    remove.disabled = busy || readonly || !record || !!proposal; historyButton.disabled = busy || !record || !!proposal; restore.disabled = busy || readonly || !chosenVersion || chosenVersion.revision === record?.revision;
    reload.disabled = copy.disabled = busy; copy.disabled ||= archived();
    exportButton.disabled=busy||!record||!!proposal||deleted||!!dirty();
    historyButton.disabled ||= record?.readOnlyShared===true;
    shareButton.disabled=busy||!record||!!proposal||deleted||!!dirty()||record.readOnlyShared===true;grantShare.disabled=busy||archived()||!shareTargets.value;shareTargets.disabled=busy;
    status.textContent = busy ? '처리 중…' : deleted ? '다른 곳에서 삭제된 문서 · 초안은 유지됩니다.' : archived() ? '보관된 대화 · 읽기 전용' : proposal ? '에이전트 초안 · 검토 후 저장하세요.' : dirty() ? '저장하지 않은 변경' : record ? '저장됨 · 버전 ' + record.revision : '새 문서';
    if(record?.readOnlyShared&&!busy)status.textContent='공유 문서 · 최신 버전 읽기 전용';
  }
  shareTargets.onchange=update;
  async function loadShares(){
    if(!record||record.readOnlyShared)return;const id=record.id,token=epoch;
    try{
      const [shares,audit]=await Promise.all([api('shares',{id}),api('share-history',{id})]);if(token!==epoch||record?.id!==id)return;
      shareList.replaceChildren();shareTargets.replaceChildren();shareAuditList.replaceChildren();
      for(const chat of conversations.filter(item=>item.id!==record.conversationId&&!item.archived&&!shares.some(share=>share.targetConversationId===item.id))){const option=node('option','',chat.title);option.value=chat.id;shareTargets.append(option);}
      for(const share of shares){const row=node('p','detail-actions');row.append(node('span','',conversations.find(chat=>chat.id===share.targetConversationId)?.title||'공유 대상 대화'),button('공유 회수',()=>changeShare(share.targetConversationId,false)));shareList.append(row);}
      for(const event of audit){const row=node('p','field-help');row.textContent=new Date(event.updatedAt*1000).toLocaleString('ko-KR')+' · '+(event.enabled?'공유 허용':'공유 회수')+' · '+(conversations.find(chat=>chat.id===event.targetConversationId)?.title||'대상 대화')+' · 당시 버전 '+event.revision;shareAuditList.append(row);}
      if(!shares.length)shareList.append(node('p','field-help','공유 중인 대화가 없습니다.'));if(!audit.length)shareAuditList.append(node('p','field-help','공유 변경 기록이 없습니다.'));update();
    }catch(reason){if(token===epoch)error.textContent=reason.message;}
  }
  async function changeShare(target,enabled){if(busy||!record||record.readOnlyShared||dirty()||!target)return;if(!confirm(enabled?'선택한 대화에 이후 변경을 포함한 최신 문서 읽기를 허용할까요?':'이 대화의 이후 문서 읽기를 차단할까요? 이미 전달된 내용은 남습니다.'))return;busy=true;update();try{await api('share',{id:record.id,targetConversationId:target,enabled,expectedRevision:record.revision});await loadShares();}catch(reason){error.textContent=reason.message;}finally{busy=false;update();}}
  function show(item) {
    sharePanel.hidden=true;
    epoch++; historyEpoch++; record = item; proposal = null; deleted = false; chosenVersion = null;
    baseline = { title: item?.title || '', body: item?.body || '' };
    name.value = baseline.title; body.value = baseline.body; editor.hidden = false; empty.hidden = true;
    preview.hidden = true; bodyLabel.hidden = false; previewButton.textContent = '미리보기'; history.hidden = conflict.hidden = true; reload.hidden = false; error.textContent = ''; update(); renderSelection(); name.focus();
  }
  function reset() { epoch++; historyEpoch++; record = baseline = chosenVersion = proposal = null; editor.hidden = true; empty.hidden = false; conflict.hidden = history.hidden = true; error.textContent = ''; update(); }
  function renderSelection() { for (const row of list.querySelectorAll('button[data-id]')) row.setAttribute('aria-pressed', String(row.dataset.id === record?.id)); }
  async function refreshList(offset=0) {
    if(offset!==0&&listBusy)return;
    const token = ++listing, id = conversationId,searchText=query.value,pinned=pinnedOnly.checked,signature=JSON.stringify([id,searchText,pinned]);
    if(listSignature!==signature){offset=0;listOffset=0;listNext=null;listSnapshot=null;pending.replaceChildren();list.replaceChildren();}
    if (!id) { listBusy=false;update();pageStatus.textContent='';pending.replaceChildren(); list.replaceChildren(node('p', 'detail-path', '에이전트와 대화를 만든 뒤 문서를 작성하세요.')); return; }
    listBusy=true;pageStatus.textContent='문서 목록 조회 중…';update();
    try {
      const [page, proposals] = await Promise.all([api('page', { conversationId: id, query: searchText,offset,pinnedOnly:pinned,...(offset?{expectedSnapshot:listSnapshot}:{}) }), api('proposals', { conversationId: id })]); if (token !== listing || id !== conversationId || !dialog.open||searchText!==query.value||pinned!==pinnedOnly.checked) return;
      const visible=page.items;listOffset=offset;listNext=page.nextOffset;listSnapshot=page.snapshot;listSignature=signature;pageStatus.textContent=(Math.floor(offset/50)+1)+'페이지 · '+visible.length+'개 문서';
      list.replaceChildren(...visible.map(item => { const row = button('', () => { if (canLeave()) loadDocument(item.id); }, 'document-row'); row.dataset.id = item.id; row.append(node('strong', '', item.title), node('small', '', '버전 ' + item.revision + ' · ' + new Date(item.updatedAt * 1000).toLocaleString('ko-KR'))); if (query.value) row.append(node('small', '', item.excerpt));const pin=button(item.pinned?'고정 해제':'고정',async()=>{pin.disabled=true;try{await api('pin',{id:item.id,pinned:!item.pinned});await refreshList();}catch(reason){error.textContent=reason.message;}finally{pin.disabled=false;}});pin.setAttribute('aria-label',item.title+' '+(item.pinned?'고정 해제':'고정'));pin.setAttribute('aria-pressed',String(!!item.pinned));const wrapper=node('div','document-list-item');wrapper.append(row,pin);return wrapper; }));
      pending.replaceChildren(...(proposals.length ? [node('h3', '', '검토할 문서 초안')] : []), ...proposals.map(item => button(item.title + ' · ' + (item.targetId ? '수정 제안' : '새 문서'), () => { if (canLeave()) reviewProposal(item.id); }, 'document-row')));
      if (!visible.length) list.append(node('p', 'detail-path',pinnedOnly.checked?'이 범위에 고정한 문서가 없습니다.':query.value ? '검색 조건에 맞는 문서가 없습니다.' : '아직 문서가 없습니다. 새 문서로 내용을 정리하세요.')); renderSelection();
    } catch (reason) { if (token === listing){error.textContent = reason.message;pageStatus.textContent='목록을 불러오지 못했습니다. 같은 범위의 이전 목록과 페이지는 유지합니다.';} }
    finally{if(token===listing){listBusy=false;update();}}
  }
  async function loadDocument(id) {
    const token = ++epoch; error.textContent = ''; busy = true; update();
    try { const item = await api('get', { id,conversationId }); if (token === epoch && dialog.open) show(item); }
    catch (reason) { if (token === epoch){if(record?.readOnlyShared){reset();name.value=body.value='';preview.replaceChildren();}error.textContent = reason.message;} }
    finally { busy = false; update(); }
  }
  async function open() {
    if (dialog.open) return; dialog.showModal(); busy = true; update(); error.textContent = '';
    try {
      const snapshot = await window.room.request('workspace.snapshot'); conversations = snapshot.conversations;
      scope.replaceChildren(...conversations.map(item => { const option = node('option', '', item.title + (item.archived ? ' · 보관됨' : '')); option.value = item.id; return option; }));
      const selected = $('composer').dataset.conversationId;
      conversationId = conversations.some(item => item.id === selected) ? selected : conversations[0]?.id || ''; scope.value = conversationId;
      reset(); await refreshList();
    } catch (reason) { error.textContent = reason.message; } finally { busy = false; update(); }
  }
  async function reviewProposal(id) {
    const token = ++epoch; busy = true; update(); error.textContent = '';
    try {
      const item = await api('proposal', { id }); if (token !== epoch) return;
      if (item.status !== 'pending') throw new Error('이미 처리된 초안입니다. 목록을 새로 확인해주세요.');
      show(item.before || null); proposal = item; name.value = item.title; body.value = item.body; update();
    } catch (reason) { error.textContent = reason.message; } finally { busy = false; update(); }
  }
  async function rejectProposal() {
    if (!proposal || !canLeave()) return; busy = true; update(); error.textContent = '';
    try { await api('resolve', { id: proposal.id, approved: false }); reset(); await refreshList(); }
    catch (reason) { error.textContent = reason.message; } finally { busy = false; update(); }
  }
  async function saveDocument(asCopy = false) {
    if (busy || archived() || record?.readOnlyShared || !baseline || !name.value.trim() || !asCopy && deleted) return;
    busy = true; update(); error.textContent = '';
    const current = record;
    try {
      let item;
      if (proposal) {
        const resolved = await api('resolve', { id: proposal.id, approved: true, saveAsNew: asCopy, changes: { title: name.value, body: body.value } });
        item = await api('get', { id: resolved.resultId });
      } else item = await api('save', { conversationId, title: name.value, body: body.value, ...(!asCopy && current ? { id: current.id, expectedRevision: current.revision } : {}) });
      show(item); await refreshList();
    } catch (reason) {
      error.textContent = reason.message;
      if (current && !asCopy) await checkConflict(current);
    } finally { busy = false; update(); }
  }
  async function checkConflict(current) {
    try {
      const latest = await api('get', { id: current.id });
      if (latest.revision === current.revision) return;
      conflict.hidden = false; conflictText.textContent = '다른 곳에서 저장된 버전 ' + latest.revision + '이 있습니다. 내 초안은 유지됩니다. 최신 내용과 비교하거나 새 문서로 저장하세요.';
      latestTitle.textContent = latest.title; latestBody.textContent = latest.body;
    } catch { /* The original save error remains visible; the draft is untouched. */ }
  }
  async function loadHistory() {
    if (!record || busy) return; busy = true; update(); error.textContent = ''; const token = ++historyEpoch;
    try {
      const items = await api('history', { id: record.id }); if (token !== historyEpoch) return;
      history.hidden = false; versionSelect.replaceChildren(...items.map(item => { const option = node('option', '', '버전 ' + item.revision + ' · ' + new Date(item.updatedAt * 1000).toLocaleString('ko-KR')); option.value = item.revision; return option; }));
      await readVersion();
    } catch (reason) { error.textContent = reason.message; } finally { busy = false; update(); }
  }
  async function readVersion() {
    const token = ++historyEpoch; chosenVersion = null; update();
    try { const value = await api('get', { id: record.id, revision: Number(versionSelect.value) }); if (token !== historyEpoch) return; chosenVersion = value; versionTitle.textContent = value.title; versionBody.textContent = value.body; }
    catch (reason) { if (token === historyEpoch) error.textContent = reason.message; } finally { update(); }
  }
  async function restoreVersion() {
    if (!chosenVersion || busy || archived() || deleted || !canLeave()) return;
    if (!confirm('버전 ' + chosenVersion.revision + '의 내용으로 복원할까요? 현재 내용은 버전 기록에 남고 새 버전으로 저장됩니다.')) return;
    const version = chosenVersion, current = record; busy = true; update(); error.textContent = '';
    try { const item = await api('save', { id: current.id, expectedRevision: current.revision, title: version.title, body: version.body }); show(item); await refreshList(); }
    catch (reason) { error.textContent = reason.message; await checkConflict(current); } finally { busy = false; update(); }
  }
  async function exportSaved(){
    if(busy||!record||proposal||deleted||dirty())return;
    busy=true;update();error.textContent='';let result;
    try{result=await window.room.request('workspace.document.download',{id:record.id,expectedRevision:record.revision});}
    catch(reason){error.textContent=reason.message;}
    finally{busy=false;update();if(result?.saved)status.textContent='저장본 내보냄 · 버전 '+result.revision;}
  }
  async function deleteDocument() {
    if (!record || record.readOnlyShared || !canLeave() || archived() || deleted || !confirm('이 문서와 버전 기록을 모두 삭제할까요? 되돌릴 수 없습니다.')) return;
    busy = true; update(); error.textContent = ''; const current = record;
    try { await api('delete', { id: current.id, expectedRevision: current.revision }); reset(); await refreshList(); }
    catch (reason) { error.textContent = reason.message; await checkConflict(current); } finally { busy = false; update(); }
  }
  function togglePreview() { if (preview.hidden) { preview.innerHTML = markdown.render(body.value); preview.hidden = false; bodyLabel.hidden = true; previewButton.textContent = '편집으로'; } else { preview.hidden = true; bodyLabel.hidden = false; previewButton.textContent = '미리보기'; } }
  name.oninput = body.oninput = update; editor.onsubmit = event => { event.preventDefault(); saveDocument(); };
  let searchTimer; query.oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(refreshList, 180); };
  scope.onchange = () => { if (!canLeave()) { scope.value = conversationId; return; } conversationId = scope.value; query.value = ''; reset(); refreshList(); };
  window.addEventListener('workspace:open-document', async event => {
    if (!event.detail?.id || !canLeave()) return;
    try { const item = await api('get', { id: event.detail.id }); if (!dialog.open) await open(); conversationId = item.conversationId; scope.value = conversationId; query.value = ''; reset(); await refreshList(); await loadDocument(item.id); }
    catch (reason) { error.textContent = reason.message; }
  });
  versionSelect.onchange = readVersion;
  dialog.addEventListener('cancel', event => { event.preventDefault(); requestClose(); });
  dialog.addEventListener('close', () => { epoch++; listing++; historyEpoch++;listBusy=false;clearTimeout(searchTimer); launch.focus(); });
  window.addEventListener('beforeunload', event => { if (dialog.open && (dirty() || busy)) { event.preventDefault(); event.returnValue = ''; } });
  dialog.addEventListener('keydown', event => { if ((event.ctrlKey || event.metaKey) && ['s', 'k', 'n'].includes(event.key.toLowerCase())) { event.preventDefault(); event.stopPropagation(); if (event.key.toLowerCase() === 's') saveDocument(); } });
  preview.addEventListener('click', event => { const link = event.target.closest('a'); if (link) { event.preventDefault(); window.room.request('workspace.link.open', { url: link.href }).catch(reason => { error.textContent = reason.message; }); } });
  function refreshChangedList() {
    if(listOffset===0){refreshList();return;}
    listing++;listBusy=false;update();
    pageStatus.textContent='문서 목록이 변경됐습니다. 현재 페이지는 유지합니다. 처음부터 새로고침해주세요.';
  }
  window.room.subscribe(event => {
    if (!dialog.open) return;
    if(record?.readOnlyShared&&event.type==='workspace.document.deleted'&&event.id===record.id){reset();name.value=body.value='';preview.replaceChildren();refreshChangedList();return;}
    if(record?.readOnlyShared&&event.type==='workspace.updated'&&event.kind==='conversation'&&event.item.id===record.conversationId&&event.item.archived){loadDocument(record.id);}
    if(event.type==='workspace.updated'&&event.kind==='document_share'&&event.item.targetConversationId===conversationId){refreshChangedList();if(record?.readOnlyShared&&record.id===event.item.documentId&&!busy)loadDocument(record.id);}
    if(event.type==='workspace.updated'&&event.kind==='document'&&record?.readOnlyShared&&record.id===event.item.id&&!busy)loadDocument(record.id);
    if(event.type==='workspace.updated'&&event.kind==='document_pin')refreshChangedList();
    if (event.type === 'workspace.updated' && event.kind === 'document_proposal' && event.item.conversationId === conversationId) refreshChangedList();
    if (event.type === 'workspace.updated' && event.kind === 'document') { refreshChangedList(); if (event.item.conversationId === conversationId && !busy && event.item.id === record?.id && event.item.revision !== record.revision) error.textContent = '다른 곳에서 문서가 변경됐습니다. 저장 시 최신 버전을 확인합니다.'; }
    if (event.type === 'workspace.updated' && event.kind === 'conversation') { const index = conversations.findIndex(item => item.id === event.item.id); const previous=index>=0?conversations[index]:null;if (index >= 0) conversations[index] = event.item; update();if(previous&&previous.archived!==event.item.archived)refreshChangedList(); }
    if (event.type === 'workspace.document.deleted' && event.id === record?.id && !busy) { deleted = true; conflict.hidden = false; conflictText.textContent = '다른 곳에서 삭제됐습니다. 내 초안을 새 문서로 저장할 수 있습니다.'; latestTitle.textContent = latestBody.textContent = ''; reload.hidden = true; update(); }
    if (event.type === 'workspace.document.deleted') refreshChangedList();
  });
})();
