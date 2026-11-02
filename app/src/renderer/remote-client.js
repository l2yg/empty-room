(() => {
  const $=id=>document.getElementById(id),node=(tag,text)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;};
  let token='',identity=null,shares=[],selected=null,busy=false,epoch=0;
  let viewVersion=0,chat=null,beforeId=null,cursor=null,historyMode=false,watching=false,nextWatch=0,watchFailures=0;
  let streamControl=null,downloadControl=null;
  function stopStream(){streamControl?.abort();}
  const messageRows=new Map(),draftMemory=new Map(),documentDrafts=new Map();
  let uploadAllowed=false,uploadReadable=true,uploadControl=null;
  const uploadMemory=new Map(),uploadLast=new Map(),uploadPanel=node('section'),uploadFile=node('input'),uploadSend=node('button','파일 올리기 · 같은 요청 재확인'),uploadStop=node('button','파일 전송 중단'),uploadCheck=node('button','업로드 상태 확인'),uploadCancel=node('button','미등록 업로드 취소'),uploadReset=node('button','다른 파일 준비'),uploadStatus=node('p');
  uploadPanel.hidden=true;uploadFile.type='file';uploadFile.setAttribute('aria-label','공유 대화에 올릴 파일');uploadStatus.setAttribute('role','status');for(const button of [uploadSend,uploadStop,uploadCheck,uploadCancel,uploadReset])button.type='button';uploadStop.hidden=true;
  const uploadActions=node('div');uploadActions.className='actions';uploadActions.append(uploadSend,uploadStop,uploadCheck,uploadCancel,uploadReset);uploadPanel.append(node('h3','대화 보관함에 파일 올리기'),node('p','최대 64MiB · 파일은 일반 파일로 보관하며 자동 실행하지 않습니다. 등록만으로 모델을 실행하거나 작성 중인 작업 요청을 보내지 않습니다. 요청 ID와 파일 이름/크기/해시만 탭에 보관하며 파일 바이트와 접속 키는 보관하지 않습니다.'),uploadFile,uploadActions,uploadStatus);$('composer').before(uploadPanel);
  const uploadRecovery=node('button','미확인 업로드 요청 복구'),uploadRecoveryPanel=node('section');uploadRecovery.type='button';uploadRecoveryPanel.hidden=true;$('logout').after(uploadRecovery);$('workspace').append(uploadRecoveryPanel);$('clear-drafts').textContent='이 멤버의 대화 초안 지우기';
  const uploadServerHistory=node('button','서버의 내 업로드 기록');uploadServerHistory.type='button';uploadRecovery.after(uploadServerHistory);
  const uploadAttach=node('button','등록 파일을 다음 요청에 첨부'),uploadSelection=node('p'),uploadDetach=node('button','선택한 첨부 제외');uploadAttach.type=uploadDetach.type='button';uploadSelection.setAttribute('role','status');uploadActions.append(uploadAttach);$('composer').prepend(uploadSelection,uploadDetach);
  function sync(){for(const el of document.querySelectorAll('button,input,select,textarea'))el.disabled=busy;if(!busy){uploadFile.disabled=!uploadAllowed;uploadSend.disabled=!uploadAllowed||!uploadReadable;}}
  function prefix(){return identity?'empty-room.remote.'+identity.team.id+'.'+identity.member.id+'.':'';}
  function draftKey(){return selected?prefix()+selected.id:'';}
  const record=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
  const exactKeys=(value,allowed)=>record(value)&&Object.keys(value).length===allowed.length&&Object.keys(value).every(key=>allowed.includes(key));
  function validUploadIds(value){return Array.isArray(value)&&value.length<=16&&value.every(id=>typeof id==='string'&&/^[a-f0-9-]{32,36}$/.test(id))&&new Set(value).size===value.length;}
  function validAttempt(value){return value===null||record(value)&&Object.keys(value).every(key=>['id','body','uploadOperationIds'].includes(key))&&typeof value.id==='string'&&/^[a-f0-9-]{32,36}$/.test(value.id)&&typeof value.body==='string'&&value.body.length<=16000&&(!Object.hasOwn(value,'uploadOperationIds')||validUploadIds(value.uploadOperationIds));}
  function validDraft(value){return record(value)&&Object.keys(value).every(key=>['body','attempt','uploadOperationIds'].includes(key))&&typeof value.body==='string'&&value.body.length<=16000&&(!Object.hasOwn(value,'attempt')||validAttempt(value.attempt))&&(!Object.hasOwn(value,'uploadOperationIds')||validUploadIds(value.uploadOperationIds));}
  function draft(){
    const key=draftKey();if(draftMemory.has(key))return draftMemory.get(key);
    let raw;try{raw=sessionStorage.getItem(key);}catch{throw new Error('탭 초안을 읽지 못했습니다. 이전 전송 여부를 확인하고 탭 초안 지우기를 명시적으로 선택하기 전에는 새 요청을 보내지 않습니다.');}
    if(raw===null)return null;
    try{const value=raw.length<=262144?JSON.parse(raw):null;if(!validDraft(value))throw new Error();draftMemory.set(key,value);return value;}
    catch{throw new Error('저장된 초안 또는 미확인 전송 ID가 손상되었습니다. 원본은 유지합니다. 이전 전송 여부를 확인한 뒤 탭 초안 지우기를 선택하세요.');}
  }
  function saveDraft(value){const serialized=JSON.stringify(value);draftMemory.set(draftKey(),JSON.parse(serialized));try{sessionStorage.setItem(draftKey(),serialized);$('draft-status').textContent='현재 탭에 초안을 보관했습니다.';}catch{$('draft-status').textContent='탭 저장소를 사용할 수 없어 현재 화면 메모리에만 유지합니다. 창을 닫기 전에 본문과 미확인 전송 ID를 백업하세요.';}}
  function clearView(){stopStream();downloadControl?.abort();uploadControl?.abort();viewVersion++;chat=null;beforeId=cursor=null;historyMode=false;messageRows.clear();$('document').replaceChildren();$('history-tools').hidden=true;$('composer').hidden=true;uploadPanel.hidden=true;uploadFile.value='';uploadStatus.textContent='';uploadSelection.textContent='';uploadDetach.hidden=true;uploadAllowed=false;selected=null;$('body').value='';}
  function disconnect(){epoch++;token='';identity=null;shares=[];clearView();uploadRecoveryPanel.replaceChildren();uploadRecoveryPanel.hidden=true;$('offline-panel').replaceChildren();$('offline-panel').hidden=true;$('resources').replaceChildren();$('workspace').hidden=true;$('login').hidden=false;$('token').value='';$('connection').textContent='연결을 해제했습니다. 저장된 탭 초안은 별도로 지우기 전까지 남습니다.';}
  async function request(action,params={}){
    const control=new AbortController(),timer=setTimeout(()=>control.abort(),20000),generation=epoch;
    try{const response=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action,params}),signal:control.signal,credentials:'omit',cache:'no-store'});const value=await response.json();if(generation!==epoch)throw new Error('접속이 변경됐습니다.');if(!response.ok){if(response.status===401||response.status===403)disconnect();throw new Error(value.error||'요청을 처리하지 못했습니다.');}return value.result;}
    catch(reason){if(reason.name==='AbortError')throw new Error('응답 기한이 지났습니다. 전송은 처리됐을 수 있으므로 같은 ID를 유지하고 자동 재전송하지 마세요.');throw reason;}
    finally{clearTimeout(timer);}
  }
  async function run(action){if(busy)return;stopStream();busy=true;sync();$('error').textContent='';try{await action();}catch(reason){$('error').textContent=reason.message;}finally{busy=false;sync();}}
  function uploadPrefix(){return identity?'empty-room.remote-upload.'+identity.team.id+'.'+identity.member.id+'.':'';}
  function uploadKey(shareId=selected?.id){if(!identity||!shareId)throw new Error('접속 후 공유 대화를 선택하세요.');return uploadPrefix()+shareId;}
  function uploadAttempt(key){
    if(uploadMemory.has(key))return uploadMemory.get(key);
    let raw;try{raw=sessionStorage.getItem(key);}catch{throw new Error('업로드 요청 기록을 읽지 못했습니다. 새 요청을 만들기 전에 이전 등록 여부를 확인하세요.');}
    if(raw===null)return null;
    try{const value=raw.length<4096?JSON.parse(raw):undefined;if(value!==null&&(!exactKeys(value,['operationId','name','size','sha256'])||typeof value.operationId!=='string'||!/^[a-f0-9-]{32,36}$/.test(value.operationId)||typeof value.name!=='string'||![...value.name].length||[...value.name].length>200||/[\\/\u0000-\u001f\u007f]/.test(value.name)||['.','..'].includes(value.name)||!Number.isSafeInteger(value.size)||value.size<0||value.size>67108864||typeof value.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.sha256)))throw new Error();uploadMemory.set(key,value);return value;}
    catch{throw new Error('업로드 요청 기록이 손상되었습니다. 원본을 유지하며 새 요청을 만들지 않습니다.');}
  }
  function rememberUpload(key,value){uploadMemory.set(key,value);try{sessionStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}}
  function uploadDescription(attempt,result){return attempt.name+' · '+attempt.size+'바이트 · 요청 '+attempt.operationId+' · '+(result?.state==='ready'&&result.artifactId==='team-upload:'+result.id?'보관함 등록 확인: '+result.artifactId:result?.state==='canceled'?'취소 및 정리 확인':result?.state==='cleaning'?'정리 대기 · 아직 용량을 해제하지 않았습니다.':result?.state==='missing'?'현재 서버 기록 없음 · 지연된 요청의 완료 여부는 추가 확인이 필요합니다.':'결과 미확인 · 같은 요청 ID로 확인하세요.');}
  function showUploadSelection(){try{const ids=draft()?.uploadOperationIds||[];uploadSelection.textContent=ids.length?'다음 요청의 업로드 첨부 '+ids.length+'개 · '+ids.join(', '):'다음 요청에 선택한 업로드 첨부가 없습니다.';uploadDetach.hidden=!ids.length;}catch(reason){uploadSelection.textContent=reason.message;uploadDetach.hidden=true;}}
  uploadAttach.onclick=()=>run(async()=>{if(!uploadAllowed||selected?.kind!=='conversation')throw new Error('현재 대화에서 업로드 첨부를 허용하지 않습니다.');const attempt=uploadAttempt(uploadKey());if(!attempt)throw new Error('먼저 이 대화에 파일을 등록하세요.');const result=await request('upload.status',{shareId:selected.id,operationId:attempt.operationId});if(result.state!=='ready'||result.artifactId!=='team-upload:'+result.id)throw new Error('보관함 등록 완료를 먼저 확인하세요.');const previous=draft()||{body:$('body').value},ids=previous.uploadOperationIds||[];if(!ids.includes(attempt.operationId)){if(ids.length>=16)throw new Error('첨부는 최대 16개입니다.');saveDraft({...previous,uploadOperationIds:[...ids,attempt.operationId]});}showUploadSelection();});
  uploadDetach.onclick=()=>{if(busy)return;try{const previous=draft()||{body:$('body').value};saveDraft({...previous,uploadOperationIds:[]});showUploadSelection();}catch(reason){$('error').textContent=reason.message;}};
  function updateUpload(allowed){
    uploadAllowed=allowed;uploadReadable=true;uploadPanel.hidden=selected?.kind!=='conversation';if(uploadPanel.hidden)return;
    try{const key=uploadKey(),attempt=uploadAttempt(key);uploadPanel.hidden=!allowed&&!attempt;uploadStatus.textContent=attempt?uploadDescription(attempt,uploadLast.get(key)):'파일을 선택한 뒤 명시적으로 올리세요. 작업 요청은 별도로 전송합니다.';}
    catch(reason){uploadReadable=false;uploadStatus.textContent=reason.message;}
    showUploadSelection();if(!busy)sync();
  }
  uploadSend.onclick=()=>run(async()=>{
    if(!uploadAllowed||selected?.kind!=='conversation'||!navigator.onLine)throw new Error('현재 대화의 업로드 허용과 연결 상태를 확인하세요.');
    const file=uploadFile.files[0];if(!file||file.size>67108864||![...file.name].length||[...file.name].length>200||/[\\/\u0000-\u001f\u007f]/.test(file.name)||['.','..'].includes(file.name))throw new Error('64MiB 이하의 유효한 단일 파일을 선택하세요.');
    const key=uploadKey(),shareId=selected.id,generation=viewVersion,session=epoch,previous=uploadAttempt(key),control=new AbortController(),current=()=>generation===viewVersion&&session===epoch&&selected?.id===shareId;
    uploadControl=control;uploadStop.hidden=false;uploadStop.disabled=false;const timer=setTimeout(()=>control.abort(),120000);
    try{
      uploadStatus.textContent='파일 해시 확인 중';const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),byte=>byte.toString(16).padStart(2,'0')).join('');
      if(control.signal.aborted||!current())throw new Error('파일 준비를 중단했습니다.');
      if(previous&&(previous.name!==file.name||previous.size!==file.size||previous.sha256!==sha256))throw new Error('이전 요청과 다른 파일입니다. 이전 상태를 확인한 뒤 다른 파일 준비를 선택하세요.');
      const attempt=previous||{operationId:crypto.randomUUID(),name:file.name,size:file.size,sha256},persisted=rememberUpload(key,attempt);uploadStatus.textContent='전송 중 · '+attempt.operationId+(persisted?'':' · 요청 기록은 메모리에만 유지됩니다. 창을 닫지 마세요.');
      const response=await fetch('/upload',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/octet-stream','X-Share-Id':shareId,'X-Upload-Id':attempt.operationId,'X-File-Name':encodeURIComponent(file.name),'X-File-Size':String(file.size),'X-File-Sha256':sha256},body:file,signal:control.signal,credentials:'omit',cache:'no-store'}),packet=await response.json();
      if(!current())return;if(!response.ok){if(response.status===401||response.status===403)disconnect();throw new Error(packet.error||'파일 전송 결과를 확인하지 못했습니다.');}
      const result=packet.result;if(result?.state!=='ready'||result.artifactId!=='team-upload:'+result.id)throw new Error('등록 결과를 확인하지 못했습니다. 같은 요청 ID로 상태를 확인하세요.');uploadLast.set(key,result);uploadStatus.textContent=uploadDescription(attempt,result)+(persisted?'':' · 요청 기록은 메모리에만 유지됩니다.');
    }catch(reason){if(current())uploadStatus.textContent='전송이 처리됐을 수 있습니다. 요청 ID를 유지하며 상태 확인을 선택하세요. '+reason.message;throw reason;}
    finally{clearTimeout(timer);control.abort();if(uploadControl===control)uploadControl=null;uploadStop.hidden=true;}
  });
  uploadStop.onclick=()=>uploadControl?.abort();
  uploadCheck.onclick=()=>run(async()=>{const key=uploadKey(),attempt=uploadAttempt(key);if(!attempt)throw new Error('보관한 업로드 요청이 없습니다.');const result=await request('upload.status',{shareId:selected.id,operationId:attempt.operationId});uploadLast.set(key,result);updateUpload(uploadAllowed);});
  uploadCancel.onclick=()=>run(async()=>{const key=uploadKey(),attempt=uploadAttempt(key);if(!attempt)throw new Error('보관한 업로드 요청이 없습니다.');if(!confirm('미등록 업로드를 취소할까요? 이미 보관함에 등록한 파일은 삭제하지 않습니다.'))return;const result=await request('upload.cancel',{shareId:selected.id,operationId:attempt.operationId});uploadLast.set(key,result);updateUpload(uploadAllowed);});
  uploadReset.onclick=()=>run(async()=>{
    const key=uploadKey();let attempt;try{attempt=uploadAttempt(key);}catch(reason){if(!confirm(reason.message+' 서버 요청은 취소되지 않습니다. 이 탭의 손상된 기록만 지울까요?'))return;rememberUpload(key,null);uploadLast.delete(key);uploadFile.value='';updateUpload(uploadAllowed);return;}
    if(attempt){let result=await request('upload.status',{shareId:selected.id,operationId:attempt.operationId});if(result.state==='missing')result=await request('upload.cancel',{shareId:selected.id,operationId:attempt.operationId});uploadLast.set(key,result);if(!['ready','canceled'].includes(result.state))throw new Error('먼저 미등록 업로드 취소와 정리 완료를 확인하세요.');if(!confirm('이 탭의 요청 기록을 지우고 다른 파일을 준비할까요? 보관함에 등록한 파일은 그대로 남습니다.'))return;}
    rememberUpload(key,null);uploadLast.delete(key);uploadFile.value='';updateUpload(uploadAllowed);
  });
  uploadRecovery.onclick=()=>run(async()=>{
    uploadRecoveryPanel.replaceChildren();uploadRecoveryPanel.hidden=false;const start=uploadPrefix();if(!start)return;let stored=[];try{stored=Object.keys(sessionStorage);}catch{uploadRecoveryPanel.append(node('p','탭 저장소를 읽지 못했습니다. 메모리의 요청만 표시합니다.'));}
    const keys=[...new Set([...uploadMemory.keys(),...stored])].filter(key=>key.startsWith(start)&&/^[a-f0-9]{32}$/.test(key.slice(start.length))).slice(0,100);
    for(const key of keys){let attempt;try{attempt=uploadAttempt(key);}catch(reason){uploadRecoveryPanel.append(node('p',key+' · '+reason.message));continue;}if(!attempt)continue;const shareId=key.slice(start.length),row=node('section'),status=node('p',uploadDescription(attempt,uploadLast.get(key))),check=node('button','상태 확인'),cancel=node('button','미등록 요청 취소');check.type=cancel.type='button';const action=kind=>run(async()=>{if(kind==='upload.cancel'&&!confirm('이 미등록 요청을 취소할까요? 등록 완료 파일은 삭제하지 않습니다.'))return;const result=await request(kind,{shareId,operationId:attempt.operationId});uploadLast.set(key,result);status.textContent=uploadDescription(attempt,result);});check.onclick=()=>action('upload.status');cancel.onclick=()=>action('upload.cancel');row.append(node('h3','공유 '+shareId),status,check,cancel);uploadRecoveryPanel.append(row);}
    const close=node('button','요청 복구 닫기');close.type='button';close.onclick=()=>{uploadRecoveryPanel.replaceChildren();uploadRecoveryPanel.hidden=true;};uploadRecoveryPanel.append(close);
  });
  async function serverUploads(beforeId=null){
    const page=await request('upload.list',beforeId?{beforeId}:{});uploadRecoveryPanel.replaceChildren(node('h2','서버의 내 업로드 기록'),node('p','재인증한 멤버의 기록만 표시합니다. 기록 복구는 파일 재전송·작업 요청을 자동 실행하지 않습니다.'));uploadRecoveryPanel.hidden=false;
    for(const item of page.items){
      const row=node('section'),status=node('p',(item.name||'파일 준비 전 취소')+' · '+item.size+'바이트 · '+item.state+' · '+new Date(item.createdAt*1000).toLocaleString('ko-KR'));row.append(status,node('p','공유 '+item.shareId));
      if(item.recoverable){
        row.append(node('p','요청 '+item.operationId));const check=node('button','현재 상태 확인'),cancel=node('button','미등록 요청 취소');check.type=cancel.type='button';
        const action=kind=>run(async()=>{if(kind==='upload.cancel'&&!confirm('이 미등록 업로드를 취소할까요? 등록 완료 파일은 삭제하지 않습니다.'))return;const result=await request(kind,{shareId:item.shareId,operationId:item.operationId});status.textContent=(item.name||'파일 준비 전 취소')+' · '+result.state;});check.onclick=()=>action('upload.status');cancel.onclick=()=>action('upload.cancel');row.append(check,cancel);
        if(item.name&&item.sha256){const restore=node('button','이 요청을 탭에 복구');restore.type='button';restore.onclick=()=>run(async()=>{
          const key=uploadKey(item.shareId),attempt={operationId:item.operationId,name:item.name,size:item.size,sha256:item.sha256};let previous;try{previous=uploadAttempt(key);}catch(reason){throw new Error(reason.message+' 기존 기록을 명시적으로 정리한 뒤 복구하세요.');}
          if(previous&&previous.operationId!==attempt.operationId)throw new Error('이 대화의 다른 탭 요청 기록을 먼저 확인하고 다른 파일 준비로 정리하세요.');
          if(!confirm('이 업로드 요청 ID를 현재 탭에 복구할까요? 같은 공유 대화를 열어 상태를 확인하고, 미등록 파일은 원래 파일을 직접 선택해야 합니다.'))return;
          const result=await request('upload.status',{shareId:item.shareId,operationId:item.operationId});if(result.id!==item.id||result.name!==attempt.name||result.size!==attempt.size||result.sha256!==attempt.sha256)throw new Error('서버의 업로드 기록이 변경됐습니다. 목록을 다시 확인하세요.');
          const persisted=rememberUpload(key,attempt);uploadLast.set(key,result);status.textContent='요청 ID 복구 · '+result.state+(persisted?'':' · 현재 화면 메모리에만 유지됩니다.');if(selected?.id===item.shareId)updateUpload(uploadAllowed);
        });row.append(restore);}
      }else row.append(node('p','이전 형식 기록에 원래 요청 ID가 없어 탭 복구/취소를 제공하지 않습니다. 호스트의 만료 정리는 별도로 적용합니다.'));
      uploadRecoveryPanel.append(row);
    }
    if(!page.items.length)uploadRecoveryPanel.append(node('p','조회할 업로드 기록이 없습니다.'));
    if(page.beforeId){const older=node('button','이전 업로드 50개');older.type='button';older.onclick=()=>run(()=>serverUploads(page.beforeId));uploadRecoveryPanel.append(older);}
    const latest=node('button','최근 기록'),close=node('button','업로드 기록 닫기');latest.type=close.type='button';latest.onclick=()=>run(()=>serverUploads());close.onclick=()=>{uploadRecoveryPanel.replaceChildren();uploadRecoveryPanel.hidden=true;};uploadRecoveryPanel.append(latest,close);
  }
  uploadServerHistory.onclick=()=>run(()=>serverUploads());
  async function loadShares(){const items=await request('list');shares=items;$('resources').replaceChildren();for(const item of items){const option=node('option',item.name+' · '+item.kind+' · '+item.access);option.value=item.id;$('resources').append(option);}clearView();if(!items.length)$('document').append(node('p','현재 팀에 공유된 자료가 없습니다.'));}
  function renderConversation(value){
    const wanted=new Set(value.messages.map(item=>item.id));for(const [id,row]of messageRows)if(!wanted.has(id)){row.root.remove();messageRows.delete(id);}
    for(const [index,item]of value.messages.entries()){
      let row=messageRows.get(item.id);
      if(!row){row={id:item.id,root:node('section'),heading:node('h3'),body:node('pre'),status:node('p'),more:node('button','본문 이어 읽기'),restart:node('button','최신 본문 처음부터 읽기')};row.more.type=row.restart.type='button';row.more.onclick=()=>run(()=>readPart(row,false));row.restart.onclick=()=>run(()=>readPart(row,true));row.root.append(row.heading,row.body,row.status,row.more,row.restart);messageRows.set(item.id,row);}
      row.heading.textContent=item.author+' · '+new Date(item.createdAt*1000).toLocaleString('ko-KR');row.status.textContent=item.status+(item.attachments?.length?' · 첨부: '+item.attachments.map(file=>file.name+' ('+file.size+'바이트)').join(', '):'');
      if(row.revision!==item.revision){if(row.expanded)row.status.textContent+=' · 본문이 갱신되어 최근 내용부터 표시합니다.';row.body.textContent=item.body;row.revision=item.revision;row.nextOffset=item.nextOffset;row.expanded=false;}
      row.more.hidden=row.nextOffset===null;row.restart.hidden=item.nextOffset===null&&row.nextOffset===null;
      if(chat.children[index]!==row.root)chat.insertBefore(row.root,chat.children[index]||null);
    }
    beforeId=value.beforeId;$('older').hidden=!beforeId;cursor=value.cursor;$('composer').hidden=!value.canSend;updateUpload(value.canUpload===true);
  }
  async function readPart(row,restart){
    if(!selected||!row.root.isConnected)return;const shareId=selected.id,generation=++viewVersion;
    const result=await request('message',{shareId,messageId:row.id,offset:restart?0:row.nextOffset,...(!restart?{revision:row.revision}:{})});
    if(generation!==viewVersion||selected?.id!==shareId||!row.root.isConnected)return;
    row.body.textContent=restart?result.body:row.body.textContent+result.body;row.revision=result.revision;row.nextOffset=result.nextOffset;row.more.hidden=result.nextOffset===null;row.expanded=true;
  }
  function validDocumentDraft(value,shareId){
    if(!exactKeys(value,['title','body','expectedRevision','attempt'])||typeof value.title!=='string'||[...value.title].length>200||typeof value.body!=='string'||[...value.body].length>200000||!Number.isSafeInteger(value.expectedRevision)||value.expectedRevision<1)return false;
    const attempt=value.attempt;
    return attempt===null||exactKeys(attempt,['shareId','title','body','expectedRevision','operationId'])&&attempt.shareId===shareId&&typeof attempt.title==='string'&&[...attempt.title].length<=200&&typeof attempt.body==='string'&&[...attempt.body].length<=200000&&Number.isSafeInteger(attempt.expectedRevision)&&attempt.expectedRevision>0&&typeof attempt.operationId==='string'&&/^[a-f0-9-]{32,36}$/.test(attempt.operationId);
  }
  function downloadJSON(value,name){
    const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'})),link=node('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
  }
  function renderDocument(value,share){
    $('document').append(node('pre',value.body));
    if(!value.canEdit)return;
    const key=prefix()+share.id,stored=documentDrafts.get(key),form=node('form'),titleLabel=node('label','문서 이름'),title=node('input'),bodyLabel=node('label','문서 본문'),body=node('textarea'),status=node('p'),save=node('button','문서 저장'),rebase=node('button','최신 버전을 기준으로 내 초안 유지'),discard=node('button','내 편집 초안 지우고 최신 내용 사용');
    let base=stored?.expectedRevision??value.revision;
    title.maxLength=400;title.required=true;title.value=stored?.title??value.title;body.rows=16;body.maxLength=400000;body.value=stored?.body??value.body;save.type='submit';rebase.type=discard.type='button';status.setAttribute('role','status');
    const capture=()=>{const previous=documentDrafts.get(key);const draft={title:title.value,body:body.value,expectedRevision:base,...(previous?.attempt?{attempt:previous.attempt}:{})};documentDrafts.set(key,draft);return draft;};
    const describe=()=>{status.textContent='편집 기준 버전 '+base+' · 조회한 최신 버전 '+value.revision+' · 초안은 화면 메모리에 유지합니다. 창을 닫기 전 편집 초안 백업 파일을 저장하세요.'+(base!==value.revision?' 다른 곳의 수정이 있습니다. 위 최신 본문과 내 초안을 비교한 뒤 기준을 선택하세요.':'');};
    title.oninput=body.oninput=()=>{capture();describe();};
    rebase.onclick=()=>{if(busy||!confirm('위에 표시한 최신 본문을 확인했나요? 내 초안으로 이 버전을 수정합니다. 이전 저장이 미확인이면 먼저 같은 저장 ID로 결과를 확인하세요.'))return;base=value.revision;capture();describe();};
    discard.onclick=()=>{if(busy||!confirm('내 문서 편집 초안과 미확인 저장 ID를 지울까요? 이미 저장된 변경은 취소되지 않습니다.'))return;documentDrafts.delete(key);base=value.revision;title.value=value.title;body.value=value.body;describe();};
    form.onsubmit=event=>{event.preventDefault();run(async()=>{
      if(!navigator.onLine)throw new Error('오프라인에서는 문서를 저장하지 않습니다. 편집 초안은 현재 화면 메모리에 유지합니다.');
      const draft=capture(),previous=draft.attempt,payload={shareId:share.id,title:draft.title,body:draft.body,expectedRevision:draft.expectedRevision};
      if([...draft.title].length>200||[...draft.body].length>200000)throw new Error('문서 이름은 200자, 본문은 200,000자 이하로 저장하세요. 현재 편집 초안은 유지합니다.');
      const same=previous&&Object.keys(payload).every(field=>previous[field]===payload[field]);
      if(previous&&!same&&!confirm('이전 저장이 이미 반영됐을 수 있습니다. 변경한 내용의 새 저장 요청을 보낼까요? 기준 버전이 다르면 서버에서 거절합니다.'))return;
      const operationId=same?previous.operationId:crypto.randomUUID();documentDrafts.set(key,{...draft,attempt:{...payload,operationId}});status.textContent='저장 결과 확인 중 · '+operationId;
      try{const result=await request('document.save',{...payload,operationId});documentDrafts.delete(key);status.textContent='저장된 버전 '+result.revision+(result.duplicate?' · 기존 저장 결과 확인':'');await open();}
      catch(reason){status.textContent='편집 초안과 저장 ID를 유지합니다. 새로 조회해 최신 본문과 비교하거나 같은 내용으로 저장 결과를 다시 확인하세요. · '+operationId;throw reason;}
    });};
    const exportDraft=node('button','편집 초안 백업 파일 저장'),importDraft=node('button','같은 문서의 편집 초안 가져오기'),file=node('input');exportDraft.type=importDraft.type='button';file.type='file';file.accept='application/json,.json';file.hidden=true;
    const scope={teamId:identity.team.id,memberId:identity.member.id,shareId:share.id};
    exportDraft.onclick=()=>run(async()=>{const draft={...capture(),attempt:documentDrafts.get(key)?.attempt||null};if(!validDocumentDraft(draft,share.id))throw new Error('문서 이름은 200자, 본문은 200,000자 이하의 유효한 초안만 백업할 수 있습니다. 현재 입력은 유지합니다.');downloadJSON({format:'empty-room.remote-document-draft',version:1,scope,draft},'empty-room-remote-document-draft.json');status.textContent='평문 문서 초안 백업 다운로드를 요청했습니다. 본문·기준 버전·미확인 저장 ID가 포함되며 접속 키는 포함하지 않습니다. 실제 파일 저장을 확인하세요.';});
    importDraft.onclick=()=>{if(busy)return;file.value='';file.click();};
    file.onchange=()=>run(async()=>{
      const chosen=file.files[0];if(!chosen)return;const generation=viewVersion,session=epoch;
      try{
        if(chosen.size>3145728)throw new Error('문서 초안 백업은 최대 3MiB입니다.');
        const bundle=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await chosen.arrayBuffer()));
        if(!exactKeys(bundle,['format','version','scope','draft'])||bundle.format!=='empty-room.remote-document-draft'||bundle.version!==1||!exactKeys(bundle.scope,['teamId','memberId','shareId'])||Object.keys(scope).some(field=>bundle.scope[field]!==scope[field])||!validDocumentDraft(bundle.draft,share.id))throw new Error('같은 팀·멤버·공유 문서의 유효한 편집 초안 백업을 선택하세요.');
        const latest=await request('read',{shareId:share.id});
        if(generation!==viewVersion||session!==epoch||selected?.id!==share.id||identity?.team.id!==scope.teamId||identity?.member.id!==scope.memberId)throw new Error('파일 조회 중 문서나 접속이 변경됐습니다. 초안을 적용하지 않았습니다.');
        if(!latest.canEdit)throw new Error('현재 문서 편집 권한이 없어 초안을 적용하지 않았습니다.');
        if(!confirm('현재 편집 초안과 미확인 저장 ID를 파일 내용으로 바꿀까요? 이미 저장된 변경은 취소되지 않습니다. 백업의 기준 버전을 유지하며 자동 저장하지 않습니다.'))return;
        documentDrafts.set(key,bundle.draft);await open();
      }finally{file.value='';}
    });
    titleLabel.append(title);bodyLabel.append(body);const actions=node('div');actions.className='actions';actions.append(save,rebase,discard,exportDraft,importDraft);form.append(node('h3','공유 문서 편집'),titleLabel,bodyLabel,actions,file,status);$('document').append(form);describe();
  }
  function renderFile(value,share){
    const preview=node('section'),status=node('p'),first=node('button','파일 처음부터 읽기'),next=node('button','다음 텍스트 구간');first.type=next.type='button';next.hidden=true;status.setAttribute('role','status');let revision=null,nextOffset=null;
    const download=node('button','현재 공유 파일 내려받기'),cancel=node('button','파일 내려받기 취소');download.type=cancel.type='button';download.hidden=!value.canDownload;cancel.hidden=true;cancel.onclick=()=>downloadControl?.abort();
    $('document').append(node('p',value.name+' · '+value.kind+' · 등록 크기 '+value.size+'바이트'),node('p','별도로 공유한 파일의 읽기 전용 미리보기입니다. 텍스트는 64MiB까지 구간으로 읽고 이미지는 PNG로 표시합니다. 파일은 최대 64MiB까지 내려받으며 자동으로 열지 않습니다. 문서 변환·업로드는 제공하지 않습니다.'),first,next,download,cancel,status,preview);
    download.onclick=()=>run(async()=>{
      if(!navigator.onLine)throw new Error('오프라인에서는 파일을 내려받을 수 없습니다.');
      if(!confirm('현재 공유 파일을 이 기기에 저장할까요? 파일은 자동으로 열지 않으며 공유 회수로 이미 저장한 사본을 지울 수 없습니다.'))return;
      const generation=viewVersion,session=epoch,control=new AbortController();downloadControl=control;cancel.hidden=false;cancel.disabled=false;let reader;
      const timer=setTimeout(()=>control.abort(),90000),current=()=>generation===viewVersion&&session===epoch&&selected?.id===share.id;
      try{
        const response=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action:'file.download',params:{shareId:share.id,...(revision?{revision}:{})}}),signal:control.signal,credentials:'omit',cache:'no-store'});
        if(!current())return;
        if(!response.ok){const result=await response.json();if(response.status===401||response.status===403)disconnect();throw new Error(result.error||'파일을 내려받지 못했습니다.');}
        const length=response.headers.get('Content-Length'),size=Number(length),fingerprint=response.headers.get('X-File-Revision');
        if(!response.body||!/^\d+$/.test(length||'')||!Number.isSafeInteger(size)||size<0||size>67108864||!/^[a-f0-9]{64}$/.test(fingerprint||'')||!response.headers.get('Content-Type')?.startsWith('application/octet-stream'))throw new Error('파일 응답의 크기와 버전을 확인해주세요.');
        reader=response.body.getReader();const chunks=[];let received=0;
        while(true){const part=await reader.read();if(!current())return;if(part.done)break;received+=part.value.length;if(received>size)throw new Error('파일 응답이 허용 크기를 초과했습니다.');chunks.push(part.value);status.textContent='파일 수신 중 · '+received+' / '+size+'바이트';}
        if(received!==size)throw new Error('파일 수신이 도중에 잘렸습니다. 저장하지 않았습니다.');
        const blob=new Blob(chunks,{type:'application/octet-stream'});chunks.length=0;
        const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()),actual=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
        if(!current())return;if(control.signal.aborted)throw new Error('파일 내려받기가 취소됐습니다.');if(actual!==fingerprint)throw new Error('파일 내용 해시가 일치하지 않아 저장하지 않았습니다.');
        const disposition=response.headers.get('Content-Disposition')||'',encoded=/filename\*=UTF-8''([^;]+)/.exec(disposition);let name='download';if(encoded)try{name=decodeURIComponent(encoded[1]);}catch{}
        const url=URL.createObjectURL(blob),link=node('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);status.textContent='해시 확인 후 파일 저장을 요청했습니다. 실제 브라우저 저장을 확인하세요. SHA-256: '+actual;
      }catch(reason){if(current())status.textContent=control.signal.aborted?'파일 내려받기를 취소했거나 기한이 지났습니다. 자동 재시도하지 않습니다.':reason.message;throw reason;}
      finally{clearTimeout(timer);control.abort();reader?.releaseLock();if(downloadControl===control)downloadControl=null;cancel.hidden=true;}
    });
    const read=offset=>run(async()=>{
      const generation=viewVersion,result=await request('file.read',{shareId:share.id,offset,...(offset>0?{revision}:{})});
      if(generation!==viewVersion||selected?.id!==share.id)return;
      preview.replaceChildren();revision=result.revision;nextOffset=result.nextOffset??null;next.hidden=nextOffset===null;
      if(!result.supported){status.textContent='이 파일 형식은 원격 텍스트/이미지 미리보기를 지원하지 않습니다.';return;}
      if(typeof result.text==='string')preview.append(node('pre',result.text));
      else if(typeof result.image==='string'&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(result.image)){const image=node('img');image.src=result.image;image.alt=result.name||value.name;image.className='remote-file-image';preview.append(image);}
      else throw new Error('지원하는 파일 미리보기 응답을 확인해주세요.');
      status.textContent=typeof result.text==='string'?'텍스트 위치 '+offset+' · 전체 '+result.totalCharacters+' · '+(nextOffset===null?'마지막 구간':'다음 구간 있음'):'이미지 '+result.width+' × '+result.height+(result.resized?' · 미리보기 크기 조정':'');
    });
    first.onclick=()=>read(0);next.onclick=()=>{if(nextOffset!==null)read(nextOffset);};
  }
  function renderTemplate(value,share){
    const template=share.kind==='template'?value.template:{name:value.name,description:'',settings:value},settings=template.settings;
    $('document').append(node('p',template.description||'공유된 에이전트 설정입니다.'),node('p','제공자 '+settings.provider+' · 모델 '+(settings.model||'기본값')+' · 추론 '+(settings.effort||'기본값')),node('p','에이전트 간 소통 '+(settings.canCommunicate?'허용':'사용 안 함')+' · 셸 도구 '+(settings.shellTools===false?'사용 안 함':'기본 실행 정책 적용')),node('h3','에이전트 지침'),node('pre',settings.instructions||''));
    const download=node('button','다른 앱에서 가져올 템플릿 파일 저장'),status=node('p');download.type='button';status.setAttribute('role','status');
    download.onclick=()=>run(async()=>{
      const generation=viewVersion,session=epoch,bundle=await request('template.export',{shareId:share.id});
      if(generation!==viewVersion||session!==epoch||selected?.id!==share.id)throw new Error('자료나 접속이 변경되어 파일을 저장하지 않았습니다.');
      if(bundle.format!=='empty-room.agent-template'||bundle.version!==1)throw new Error('지원하는 템플릿 이동 형식을 확인해주세요.');
      if(!confirm('현재 공유된 최신 에이전트 지침과 모델 설정을 평문 템플릿으로 저장할까요? 지침에 직접 적은 민감한 내용은 파일에 포함될 수 있습니다. 다른 앱에서는 미리보기를 확인하고 프로젝트와 권한을 따로 선택하세요.'))return;
      downloadJSON(bundle,'empty-room-shared-agent-template.json');status.textContent='템플릿 다운로드를 요청했습니다. 실제 파일 저장을 확인하고 다른 앱의 템플릿 가져오기에서 검토하세요. 프로젝트 경로·접속 키·계정 로그인·파일 소유권·추가 권한 승인은 이동하지 않습니다.';
    });
    $('document').append(download,status);
  }
  async function open(before=null){
    const share=shares.find(item=>item.id===$('resources').value);if(!share)return;const generation=++viewVersion,value=await request('read',{shareId:share.id,...(before?{beforeId:before}:{})});if(generation!==viewVersion)return;
    const same=selected?.id===share.id;selected=share;uploadPanel.hidden=true;uploadAllowed=false;$('document').replaceChildren(node('h2',share.name));$('composer').hidden=true;$('history-tools').hidden=share.kind!=='conversation';messageRows.clear();chat=null;historyMode=!!before;
    if(share.kind==='conversation'){
      chat=node('div');$('document').append(chat);renderConversation(value);$('live-status').textContent=historyMode?'이전 페이지를 보는 동안 자동 갱신을 멈춥니다. 최근 대화로 돌아가면 이어집니다.':'최근 대화를 자동 확인합니다. 작업 요청은 자동 전송하지 않습니다.';
      if(value.canSend&&!same){const previous=draft();$('body').value=previous?.body||'';$('draft-status').textContent=previous?.attempt?'이전 전송 결과가 미확인일 수 있습니다. 본문이 같으면 같은 전송 ID를 재사용합니다.':'자동 전송하지 않습니다.';}
    }else if(share.kind==='document')renderDocument(value,share);
    else if(share.kind==='file')renderFile(value,share);
    else if(share.kind==='template'||share.kind==='agent')renderTemplate(value,share);
    else $('document').append(node('pre',JSON.stringify(value,null,2)));
    $('connection').textContent=identity.team.name+' · '+identity.member.name+' · 최신 조회 '+new Date().toLocaleTimeString('ko-KR');
  }
  async function watch(){
    if(watching||busy||!token||selected?.kind!=='conversation'||!chat||historyMode||!$('live').checked||document.hidden||!navigator.onLine||Date.now()<nextWatch)return;
    const generation=viewVersion,shareId=selected.id,session=epoch,control=new AbortController();streamControl=control;watching=true;let reader,buffer='',stalled=false;
    const valid=()=>generation===viewVersion&&session===epoch&&selected?.id===shareId&&!busy&&!historyMode&&$('live').checked&&!document.hidden&&navigator.onLine;
    let timer;const deadline=()=>{clearTimeout(timer);timer=setTimeout(()=>{stalled=true;control.abort();},20000);};deadline();
    try{
      const response=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action:'stream',params:{shareId,cursor}}),signal:control.signal,credentials:'omit',cache:'no-store'});
      if(!valid())return;
      if(!response.ok){const value=await response.json();if(response.status===401||response.status===403)disconnect();throw new Error(value.error||'실시간 연결을 열지 못했습니다.');}
      if(!response.body||!response.headers.get('Content-Type')?.startsWith('application/x-ndjson'))throw new Error('실시간 응답 형식을 확인해주세요.');
      reader=response.body.getReader();const decoder=new TextDecoder('utf-8',{fatal:true});
      while(valid()){
        const part=await reader.read();if(!valid())return;if(part.done){buffer+=decoder.decode();if(buffer.trim())throw new Error('실시간 응답이 도중에 잘렸습니다.');break;}
        deadline();buffer+=decoder.decode(part.value,{stream:true});if(buffer.length>65536)throw new Error('실시간 알림 한도를 초과했습니다.');
        let end;while((end=buffer.indexOf('\n'))!==-1){const packet=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(packet.status){if(packet.status===403)disconnect();throw new Error(packet.error||'실시간 연결이 종료됐습니다.');}if(typeof packet.changed!=='boolean')throw new Error('실시간 알림 형식을 확인해주세요.');
          if(packet.changed){const result=await request('watch',{shareId,cursor});if(!valid())return;if(!result.unchanged)renderConversation(result);else{$('composer').hidden=!result.canSend;updateUpload(result.canUpload===true);}}
          watchFailures=0;nextWatch=0;$('live-status').textContent='실시간 변경 알림 연결 · 최근 확인 '+new Date().toLocaleTimeString('ko-KR');
        }
      }
    }catch(reason){if(valid()&&(!control.signal.aborted||stalled)){watchFailures++;nextWatch=Date.now()+Math.min(60000,3000*2**Math.min(watchFailures,5));$('live-status').textContent='실시간 연결 재시도 대기 · '+(stalled?'응답 기한이 지났습니다.':reason.message);}}
    finally{clearTimeout(timer);control.abort();reader?.releaseLock();if(streamControl===control)streamControl=null;watching=false;}
  }
  function workerReady(registration){
    const worker=registration.installing||registration.waiting||registration.active;if(!worker)return Promise.reject(new Error('오프라인 화면 설치 상태를 확인하지 못했습니다.'));
    return new Promise((resolve,reject)=>{const cleanup=()=>{clearTimeout(timer);worker.removeEventListener('statechange',changed);},changed=()=>{if(worker.state==='activated'){cleanup();resolve();}else if(worker.state==='redundant'){cleanup();reject(new Error('오프라인 화면 설치에 실패했습니다. 현재 연결과 브라우저 저장 공간을 확인하세요.'));}},timer=setTimeout(()=>{cleanup();reject(new Error('오프라인 화면 준비 기한이 지났습니다. 설치 상태를 다시 확인해주세요.'));},20000);worker.addEventListener('statechange',changed);changed();});
  }
  $('offline-enable').onclick=()=>run(async()=>{
    if(!window.isSecureContext||!('serviceWorker'in navigator))throw new Error('신뢰할 수 있는 HTTPS와 서비스 워커를 지원하는 브라우저가 필요합니다.');
    const registration=await navigator.serviceWorker.register('/offline-worker.js',{scope:'/',updateViaCache:'none'});await workerReady(registration);$('offline-status').textContent='오프라인 공용 화면을 준비했습니다. 접속 키와 서버 자료는 저장하지 않습니다. 오프라인에서는 이 탭의 작성 초안만 확인할 수 있습니다.';
  });
  $('offline-remove').onclick=()=>run(async()=>{
    if(!confirm('오프라인 공용 화면 캐시를 삭제할까요? 작성 초안과 전송 ID는 별도로 유지합니다.'))return;
    if('serviceWorker'in navigator){const registration=await navigator.serviceWorker.getRegistration('/'),worker=registration?.active||registration?.waiting||registration?.installing;if(worker&&new URL(worker.scriptURL).pathname==='/offline-worker.js')await registration.unregister();}
    if('caches'in window)for(const name of await caches.keys())if(name.startsWith('empty-room-remote-shell-'))await caches.delete(name);
    $('offline-status').textContent='오프라인 화면 캐시를 삭제했습니다. 현재 열려 있는 화면은 계속 사용할 수 있으며 다음 새로고침에는 연결이 필요합니다.';
  });
  $('offline-drafts').onclick=()=>{
    const panel=$('offline-panel');panel.replaceChildren();panel.hidden=false;
    try{let stored=[];try{stored=Object.keys(sessionStorage);}catch{}const keys=[...new Set([...draftMemory.keys(),...stored])].filter(key=>key.startsWith('empty-room.remote.')).slice(0,100);for(const key of keys){let item;try{item=draftMemory.get(key)||JSON.parse(sessionStorage.getItem(key));}catch{continue;}if(!item||typeof item.body!=='string'||!item.body&&!item.attempt)continue;const section=node('section'),body=node('textarea');body.readOnly=true;body.rows=5;body.value=item.body.slice(0,16000);section.append(node('h3','로컬 초안 · '+key.slice('empty-room.remote.'.length)),body);if(item.attempt?.id)section.append(node('p','미확인 전송 ID: '+String(item.attempt.id).slice(0,80)+' · 이미 전달됐을 수 있습니다. 다시 연결해 같은 전송 ID로 확인하세요.'));panel.append(section);}if(!panel.childElementCount)panel.append(node('p','이 탭에 저장한 초안이 없습니다.'));const close=node('button','로컬 초안 표시 닫기');close.type='button';close.onclick=()=>{panel.replaceChildren();panel.hidden=true;};panel.append(close);}
    catch{$('error').textContent='탭 저장소를 읽지 못했습니다.';}
  };
  $('login').onsubmit=event=>{event.preventDefault();run(async()=>{token=$('token').value.trim();const result=await request('session');identity=result;$('token').value='';$('login').hidden=true;$('workspace').hidden=false;$('audit').hidden=result.member.role!=='admin';$('connection').textContent=result.team.name+' · '+result.member.name+' · '+result.member.role;await loadShares();});};
  async function showAudit(position=null,trail=[]){
    const generation=viewVersion,session=epoch,page=await request('audit.page',position?{beforeId:position}:{});
    if(generation!==viewVersion||session!==epoch||!identity)return;
    clearView();$('document').append(node('h2','팀 처리 기록 · 50개씩 조회'));
    const pageStatus=node('p',(trail.length+1)+'페이지 · '+page.items.length+'개 기록 · 최대 최근 5,000개 보관');pageStatus.setAttribute('role','status');$('document').append(pageStatus);
    for(const item of page.items){const row=node('section'),detail=item.details;row.append(node('p',(detail?.vaultPhase?'원래 요청자 · ':'')+new Date(item.createdAt*1000).toLocaleString('ko-KR')+' · '+item.actorName+' ('+item.actorId+') · '+item.role+' · '+item.action));if(item.resourceId)row.append(node('p','대상: '+item.resourceId));if(detail?.vaultPhase)row.append(node('p','비밀 사용 · '+({pending:'입력 시도',approved:'로컬 소유자 승인',canceled:'사용자 취소',failed:'입력 전 실패',inserted:'호스트 입력 완료 보고',unknown:'입력 결과 미확인'}[detail.vaultPhase]||'단계 미확인')+' · 에이전트 '+detail.agentId+' · 사용 ID '+detail.operationId+' · 사이트의 로그인/거래 성공을 확인한 기록은 아닙니다.'));if(detail?.documentId)row.append(node('p','문서 '+detail.documentId+' · 버전 '+detail.beforeRevision+' → '+detail.revision+' · '+(detail.duplicate?'기존 저장 결과 확인':'새 저장')+' · 저장 ID '+detail.operationId));if(detail?.shareRevision)row.append(node('p','공유 버전 '+detail.shareRevision+(detail.access?' · 허용 범위 '+detail.access:'')));$('document').append(row);}
    const actions=node('div');actions.className='actions';
    if(trail.length){const previous=node('button','이전 50개');previous.type='button';previous.onclick=()=>run(()=>showAudit(trail.at(-1),trail.slice(0,-1)));actions.append(previous);}
    if(page.beforeId){const next=node('button','다음 50개');next.type='button';next.onclick=()=>run(()=>showAudit(page.beforeId,[...trail,position]));actions.append(next);}
    const refresh=node('button','처음부터 새로고침');refresh.type='button';refresh.onclick=()=>run(()=>showAudit());actions.append(refresh);$('document').append(actions);
  }
  $('audit').onclick=()=>run(()=>showAudit());
  $('refresh').onclick=()=>run(loadShares);$('open').onclick=()=>run(open);$('logout').onclick=disconnect;
  $('resources').onchange=clearView;$('older').onclick=()=>run(()=>open(beforeId));$('latest').onclick=()=>run(()=>open());$('live').onchange=()=>{stopStream();nextWatch=0;$('live-status').textContent=$('live').checked?'최근 대화의 실시간 변경 알림을 재연결합니다.':'실시간 변경 알림을 멈췄습니다.';};
  function draftScope(){if(!identity||selected?.kind!=='conversation')throw new Error('재인증한 뒤 복구할 공유 대화를 먼저 열어주세요.');return {teamId:identity.team.id,memberId:identity.member.id,shareId:selected.id};}
  $('draft-export').onclick=()=>run(async()=>{
    const scope=draftScope(),value=draft()||{},bundle={format:'empty-room.remote-draft',version:1,scope,body:$('body').value,attempt:value.attempt||null,...(value.uploadOperationIds?{uploadOperationIds:value.uploadOperationIds}:{})};
    downloadJSON(bundle,'empty-room-remote-draft.json');$('draft-status').textContent='평문 초안 백업 다운로드를 요청했습니다. 브라우저에서 실제 저장 여부를 확인하세요.';
  });
  $('draft-import').onclick=()=>{if(busy)return;try{draftScope();$('draft-file').value='';$('draft-file').click();}catch(reason){$('error').textContent=reason.message;}};
  $('draft-file').onchange=()=>run(async()=>{
    const file=$('draft-file').files[0];if(!file)return;const scope=draftScope(),generation=viewVersion;
    try{
      if(file.size>262144)throw new Error('초안 백업은 최대 256KiB입니다.');
      const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()));
      if(!record(value)||Object.keys(value).some(key=>!['format','version','scope','body','attempt','uploadOperationIds'].includes(key))||!['format','version','scope','body','attempt'].every(key=>Object.hasOwn(value,key))||value.format!=='empty-room.remote-draft'||value.version!==1||!exactKeys(value.scope,['teamId','memberId','shareId'])||Object.keys(scope).some(key=>value.scope[key]!==scope[key])||!validDraft({body:value.body,attempt:value.attempt,...(Object.hasOwn(value,'uploadOperationIds')?{uploadOperationIds:value.uploadOperationIds}:{})}))throw new Error('같은 팀·멤버·공유 대화의 유효한 초안 백업을 선택해주세요.');
      const access=await request('watch',{shareId:scope.shareId,cursor});if(!access.canSend){$('composer').hidden=true;throw new Error('현재 이 대화의 작업 요청을 허용하지 않아 초안을 적용하지 않았습니다.');}
      if(generation!==viewVersion||Object.keys(scope).some(key=>draftScope()[key]!==scope[key]))throw new Error('초안 조회 중 대화나 접속이 변경됐습니다.');
      if(($('body').value||draft()?.attempt)&&!confirm('현재 초안과 미확인 전송 ID를 이 백업으로 바꿀까요? 이미 전달된 요청은 취소되지 않습니다.'))return;
      saveDraft({body:value.body,attempt:value.attempt,uploadOperationIds:value.uploadOperationIds||[]});$('body').value=value.body;showUploadSelection();$('draft-status').textContent='백업을 복구했습니다. 내용과 첨부 선택·미확인 전송 ID를 검토하세요. 자동 전송하지 않습니다.';
    }finally{$('draft-file').value='';}
  });
  $('clear-drafts').onclick=()=>{if(!identity||!confirm('이 멤버의 탭 초안과 첨부 선택·미확인 전송 ID를 지울까요? 이미 전달됐을 수 있는 요청은 취소되지 않습니다.'))return;const start=prefix();for(const key of draftMemory.keys())if(key.startsWith(start))draftMemory.set(key,{body:''});if(selected?.kind==='conversation')draftMemory.set(draftKey(),{body:''});$('body').value='';uploadSelection.textContent='';uploadDetach.hidden=true;try{for(const key of Object.keys(sessionStorage))if(key.startsWith(start))sessionStorage.removeItem(key);$('draft-status').textContent='탭 초안을 지웠습니다.';}catch{$('error').textContent='탭 저장소를 정리하지 못했습니다. 브라우저의 사이트 데이터도 확인해주세요.';}};
  $('body').oninput=()=>{if(selected){try{const previous=draft()||{};saveDraft({...previous,body:$('body').value});}catch(reason){$('error').textContent=reason.message;}}};
  $('composer').onsubmit=event=>{event.preventDefault();run(async()=>{
    if(!selected||!navigator.onLine)throw new Error('오프라인입니다. 초안은 유지하며 자동 전송하지 않습니다.');
    const text=$('body').value,previous=draft()||{},attempt=previous.attempt,uploadOperationIds=previous.uploadOperationIds||[],same=attempt?.body===text&&JSON.stringify(attempt.uploadOperationIds||[])===JSON.stringify(uploadOperationIds);
    if(attempt&&!same&&!confirm('이전 내용과 첨부가 이미 전달됐을 수 있습니다. 변경한 내용의 새 요청을 보낼까요?'))return;
    const operationId=same?attempt.id:crypto.randomUUID();saveDraft({body:text,uploadOperationIds,attempt:{id:operationId,body:text,uploadOperationIds}});$('draft-status').textContent='전송 ID: '+operationId;
    const result=await request('send',{shareId:selected.id,body:text,operationId,uploadOperationIds});saveDraft({body:''});$('body').value='';$('draft-status').textContent='전달 기록 확인: '+result.id+(result.duplicate?' · 기존 요청 확인':'');await open();
  });};
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stopStream();else nextWatch=0;});
  window.addEventListener('offline',()=>{stopStream();downloadControl?.abort();uploadControl?.abort();$('connection').textContent='오프라인 · 표시 중인 자료는 이전 조회본입니다. 초안을 자동 전송하지 않습니다.';});
  window.addEventListener('online',()=>{nextWatch=0;$('connection').textContent=token?'다시 연결할 수 있습니다. 최근 대화의 자동 조회는 이어지며 요청은 자동 전송하지 않습니다.':'접속 키로 다시 연결하세요.';});
  let watchTimer=setInterval(watch,3000);
  if('serviceWorker'in navigator){navigator.serviceWorker.addEventListener('controllerchange',()=>{$('offline-status').textContent='오프라인 화면 버전이 준비됐습니다. 작성 초안을 유지한 채 원할 때 새로고침하세요.';});navigator.serviceWorker.getRegistration('/').then(registration=>{if(registration&&new URL((registration.active||registration.waiting||registration.installing).scriptURL).pathname==='/offline-worker.js')registration.update().catch(()=>{});}).catch(()=>{});}
  window.addEventListener('pagehide',()=>{disconnect();clearInterval(watchTimer);});
  window.addEventListener('pageshow',event=>{if(event.persisted){busy=false;sync();clearInterval(watchTimer);watchTimer=setInterval(watch,3000);}});
})();
