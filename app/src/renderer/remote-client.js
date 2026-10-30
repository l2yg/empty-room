(() => {
  const $=id=>document.getElementById(id),node=(tag,text)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;};
  let token='',identity=null,shares=[],selected=null,busy=false,epoch=0;
  let viewVersion=0,chat=null,beforeId=null,cursor=null,historyMode=false,watching=false,nextWatch=0,watchFailures=0;
  const messageRows=new Map(),draftMemory=new Map();
  function sync(){for(const el of document.querySelectorAll('button,input,select,textarea'))el.disabled=busy;}
  function prefix(){return identity?'empty-room.remote.'+identity.team.id+'.'+identity.member.id+'.':'';}
  function draftKey(){return selected?prefix()+selected.id:'';}
  function draft(){const key=draftKey();if(draftMemory.has(key))return draftMemory.get(key);try{const value=JSON.parse(sessionStorage.getItem(key)||'null');if(value)draftMemory.set(key,value);return value;}catch{return null;}}
  function saveDraft(value){const serialized=JSON.stringify(value);draftMemory.set(draftKey(),JSON.parse(serialized));try{sessionStorage.setItem(draftKey(),serialized);$('draft-status').textContent='현재 탭에 초안을 보관했습니다.';}catch{$('draft-status').textContent='탭 저장소를 사용할 수 없어 현재 화면 메모리에만 유지합니다. 창을 닫기 전에 본문과 미확인 전송 ID를 백업하세요.';}}
  function clearView(){viewVersion++;chat=null;beforeId=cursor=null;historyMode=false;messageRows.clear();$('document').replaceChildren();$('history-tools').hidden=true;$('composer').hidden=true;selected=null;$('body').value='';}
  function disconnect(){epoch++;token='';identity=null;shares=[];clearView();$('offline-panel').replaceChildren();$('offline-panel').hidden=true;$('resources').replaceChildren();$('workspace').hidden=true;$('login').hidden=false;$('token').value='';$('connection').textContent='연결을 해제했습니다. 저장된 탭 초안은 별도로 지우기 전까지 남습니다.';}
  async function request(action,params={}){
    const control=new AbortController(),timer=setTimeout(()=>control.abort(),20000),generation=epoch;
    try{const response=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({action,params}),signal:control.signal,credentials:'omit',cache:'no-store'});const value=await response.json();if(generation!==epoch)throw new Error('접속이 변경됐습니다.');if(!response.ok){if(response.status===401||response.status===403)disconnect();throw new Error(value.error||'요청을 처리하지 못했습니다.');}return value.result;}
    catch(reason){if(reason.name==='AbortError')throw new Error('응답 기한이 지났습니다. 전송은 처리됐을 수 있으므로 같은 ID를 유지하고 자동 재전송하지 마세요.');throw reason;}
    finally{clearTimeout(timer);}
  }
  async function run(action){if(busy)return;busy=true;sync();$('error').textContent='';try{await action();}catch(reason){$('error').textContent=reason.message;}finally{busy=false;sync();}}
  async function loadShares(){const items=await request('list');shares=items;$('resources').replaceChildren();for(const item of items){const option=node('option',item.name+' · '+item.kind+' · '+item.access);option.value=item.id;$('resources').append(option);}clearView();if(!items.length)$('document').append(node('p','현재 팀에 공유된 자료가 없습니다.'));}
  function renderConversation(value){
    const wanted=new Set(value.messages.map(item=>item.id));for(const [id,row]of messageRows)if(!wanted.has(id)){row.root.remove();messageRows.delete(id);}
    for(const [index,item]of value.messages.entries()){
      let row=messageRows.get(item.id);
      if(!row){row={id:item.id,root:node('section'),heading:node('h3'),body:node('pre'),status:node('p'),more:node('button','본문 이어 읽기'),restart:node('button','최신 본문 처음부터 읽기')};row.more.type=row.restart.type='button';row.more.onclick=()=>run(()=>readPart(row,false));row.restart.onclick=()=>run(()=>readPart(row,true));row.root.append(row.heading,row.body,row.status,row.more,row.restart);messageRows.set(item.id,row);}
      row.heading.textContent=item.author+' · '+new Date(item.createdAt*1000).toLocaleString('ko-KR');row.status.textContent=item.status;
      if(row.revision!==item.revision){if(row.expanded)row.status.textContent+=' · 본문이 갱신되어 최근 내용부터 표시합니다.';row.body.textContent=item.body;row.revision=item.revision;row.nextOffset=item.nextOffset;row.expanded=false;}
      row.more.hidden=row.nextOffset===null;row.restart.hidden=item.nextOffset===null&&row.nextOffset===null;
      if(chat.children[index]!==row.root)chat.insertBefore(row.root,chat.children[index]||null);
    }
    beforeId=value.beforeId;$('older').hidden=!beforeId;cursor=value.cursor;$('composer').hidden=!value.canSend;
  }
  async function readPart(row,restart){
    if(!selected||!row.root.isConnected)return;const shareId=selected.id,generation=++viewVersion;
    const result=await request('message',{shareId,messageId:row.id,offset:restart?0:row.nextOffset,...(!restart?{revision:row.revision}:{})});
    if(generation!==viewVersion||selected?.id!==shareId||!row.root.isConnected)return;
    row.body.textContent=restart?result.body:row.body.textContent+result.body;row.revision=result.revision;row.nextOffset=result.nextOffset;row.more.hidden=result.nextOffset===null;row.expanded=true;
  }
  async function open(before=null){
    const share=shares.find(item=>item.id===$('resources').value);if(!share)return;const generation=++viewVersion,value=await request('read',{shareId:share.id,...(before?{beforeId:before}:{})});if(generation!==viewVersion)return;
    const same=selected?.id===share.id;selected=share;$('document').replaceChildren(node('h2',share.name));$('composer').hidden=true;$('history-tools').hidden=share.kind!=='conversation';messageRows.clear();chat=null;historyMode=!!before;
    if(share.kind==='conversation'){
      chat=node('div');$('document').append(chat);renderConversation(value);$('live-status').textContent=historyMode?'이전 페이지를 보는 동안 자동 갱신을 멈춥니다. 최근 대화로 돌아가면 이어집니다.':'최근 대화를 자동 확인합니다. 작업 요청은 자동 전송하지 않습니다.';
      if(value.canSend&&!same){const previous=draft();$('body').value=previous?.body||'';$('draft-status').textContent=previous?.attempt?'이전 전송 결과가 미확인일 수 있습니다. 본문이 같으면 같은 전송 ID를 재사용합니다.':'자동 전송하지 않습니다.';}
    }else $('document').append(node('pre',share.kind==='document'?value.body:JSON.stringify(value,null,2)));
    $('connection').textContent=identity.team.name+' · '+identity.member.name+' · 최신 조회 '+new Date().toLocaleTimeString('ko-KR');
  }
  async function watch(){
    if(watching||busy||!token||selected?.kind!=='conversation'||!chat||historyMode||!$('live').checked||document.hidden||!navigator.onLine||Date.now()<nextWatch)return;
    const generation=viewVersion,shareId=selected.id;watching=true;
    try{const result=await request('watch',{shareId,cursor});if(generation!==viewVersion||selected?.id!==shareId||busy||historyMode||!$('live').checked)return;watchFailures=0;nextWatch=0;if(!result.unchanged)renderConversation(result);else $('composer').hidden=!result.canSend;$('live-status').textContent='자동 갱신 · 최근 확인 '+new Date().toLocaleTimeString('ko-KR');}
    catch(reason){if(generation===viewVersion&&selected?.id===shareId){watchFailures++;nextWatch=Date.now()+Math.min(60000,3000*2**Math.min(watchFailures,5));$('live-status').textContent='응답 갱신 대기 · '+reason.message;}}
    finally{watching=false;}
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
  $('audit').onclick=()=>run(async()=>{const records=await request('audit');clearView();$('document').append(node('h2','팀 처리 기록 · 최근 100개'));for(const item of records)$('document').append(node('p',new Date(item.createdAt*1000).toLocaleString('ko-KR')+' · '+item.actorName+' · '+item.role+' · '+item.action));});
  $('refresh').onclick=()=>run(loadShares);$('open').onclick=()=>run(open);$('logout').onclick=disconnect;
  $('resources').onchange=clearView;$('older').onclick=()=>run(()=>open(beforeId));$('latest').onclick=()=>run(()=>open());$('live').onchange=()=>{nextWatch=0;$('live-status').textContent=$('live').checked?'최근 대화에서는 자동 조회를 재개합니다.':'자동 조회를 멈췄습니다.';};
  function draftScope(){if(!identity||selected?.kind!=='conversation')throw new Error('재인증한 뒤 복구할 공유 대화를 먼저 열어주세요.');return {teamId:identity.team.id,memberId:identity.member.id,shareId:selected.id};}
  $('draft-export').onclick=()=>run(async()=>{
    const scope=draftScope(),value=draft()||{},bundle={format:'empty-room.remote-draft',version:1,scope,body:$('body').value,attempt:value.attempt||null};
    const url=URL.createObjectURL(new Blob([JSON.stringify(bundle,null,2)],{type:'application/json'})),link=node('a');link.href=url;link.download='empty-room-remote-draft.json';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);$('draft-status').textContent='평문 초안 백업 다운로드를 요청했습니다. 브라우저에서 실제 저장 여부를 확인하세요.';
  });
  $('draft-import').onclick=()=>{if(busy)return;try{draftScope();$('draft-file').value='';$('draft-file').click();}catch(reason){$('error').textContent=reason.message;}};
  $('draft-file').onchange=()=>run(async()=>{
    const file=$('draft-file').files[0];if(!file)return;const scope=draftScope(),generation=viewVersion;
    try{
      if(file.size>262144)throw new Error('초안 백업은 최대 256KiB입니다.');
      const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())),record=item=>!!item&&typeof item==='object'&&!Array.isArray(item),keys=(item,allowed)=>record(item)&&Object.keys(item).length===allowed.length&&Object.keys(item).every(key=>allowed.includes(key));
      if(!keys(value,['format','version','scope','body','attempt'])||value.format!=='empty-room.remote-draft'||value.version!==1||!keys(value.scope,['teamId','memberId','shareId'])||Object.keys(scope).some(key=>value.scope[key]!==scope[key])||typeof value.body!=='string'||value.body.length>16000||value.attempt!==null&&(!keys(value.attempt,['id','body'])||typeof value.attempt.id!=='string'||!/^[a-f0-9-]{32,36}$/.test(value.attempt.id)||typeof value.attempt.body!=='string'||value.attempt.body.length>16000))throw new Error('같은 팀·멤버·공유 대화의 유효한 초안 백업을 선택해주세요.');
      const access=await request('watch',{shareId:scope.shareId,cursor});if(!access.canSend){$('composer').hidden=true;throw new Error('현재 이 대화의 작업 요청을 허용하지 않아 초안을 적용하지 않았습니다.');}
      if(generation!==viewVersion||Object.keys(scope).some(key=>draftScope()[key]!==scope[key]))throw new Error('초안 조회 중 대화나 접속이 변경됐습니다.');
      if(($('body').value||draft()?.attempt)&&!confirm('현재 초안과 미확인 전송 ID를 이 백업으로 바꿀까요? 이미 전달된 요청은 취소되지 않습니다.'))return;
      saveDraft({body:value.body,attempt:value.attempt});$('body').value=value.body;$('draft-status').textContent='백업을 복구했습니다. 내용과 미확인 전송 ID를 검토하세요. 자동 전송하지 않습니다.';
    }finally{$('draft-file').value='';}
  });
  $('clear-drafts').onclick=()=>{if(!identity||!confirm('이 멤버의 탭 초안과 미확인 전송 ID를 지울까요? 이미 전달됐을 수 있는 요청은 취소되지 않습니다.'))return;const start=prefix();for(const key of draftMemory.keys())if(key.startsWith(start))draftMemory.set(key,{body:''});$('body').value='';try{for(const key of Object.keys(sessionStorage))if(key.startsWith(start))sessionStorage.removeItem(key);$('draft-status').textContent='탭 초안을 지웠습니다.';}catch{$('error').textContent='탭 저장소를 정리하지 못했습니다. 브라우저의 사이트 데이터도 확인해주세요.';}};
  $('body').oninput=()=>{if(selected){const previous=draft()||{};saveDraft({...previous,body:$('body').value});}};
  $('composer').onsubmit=event=>{event.preventDefault();run(async()=>{
    if(!selected||!navigator.onLine)throw new Error('오프라인입니다. 초안은 유지하며 자동 전송하지 않습니다.');
    const text=$('body').value,previous=draft()||{},attempt=previous.attempt;
    if(attempt&&attempt.body!==text&&!confirm('이전 내용이 이미 전달됐을 수 있습니다. 다른 내용의 새 요청을 보낼까요?'))return;
    const operationId=attempt?.body===text?attempt.id:crypto.randomUUID();saveDraft({body:text,attempt:{id:operationId,body:text}});$('draft-status').textContent='전송 ID: '+operationId;
    const result=await request('send',{shareId:selected.id,body:text,operationId});saveDraft({body:''});$('body').value='';$('draft-status').textContent='전달 기록 확인: '+result.id+(result.duplicate?' · 기존 요청 확인':'');await open();
  });};
  window.addEventListener('offline',()=>{$('connection').textContent='오프라인 · 표시 중인 자료는 이전 조회본입니다. 초안을 자동 전송하지 않습니다.';});
  window.addEventListener('online',()=>{nextWatch=0;$('connection').textContent=token?'다시 연결할 수 있습니다. 최근 대화의 자동 조회는 이어지며 요청은 자동 전송하지 않습니다.':'접속 키로 다시 연결하세요.';});
  let watchTimer=setInterval(watch,3000);
  if('serviceWorker'in navigator){navigator.serviceWorker.addEventListener('controllerchange',()=>{$('offline-status').textContent='오프라인 화면 버전이 준비됐습니다. 작성 초안을 유지한 채 원할 때 새로고침하세요.';});navigator.serviceWorker.getRegistration('/').then(registration=>{if(registration&&new URL((registration.active||registration.waiting||registration.installing).scriptURL).pathname==='/offline-worker.js')registration.update().catch(()=>{});}).catch(()=>{});}
  window.addEventListener('pagehide',()=>{disconnect();clearInterval(watchTimer);});
  window.addEventListener('pageshow',event=>{if(event.persisted){busy=false;sync();clearInterval(watchTimer);watchTimer=setInterval(watch,3000);}});
})();
