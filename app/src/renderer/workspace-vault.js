(() => {
  const api=(action,params={})=>window.room.request('workspace.vault.'+action,params);
  const node=(tag,text)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;return item;};
  const button=(text,action)=>{const item=node('button',text);item.type='button';item.className='secondary-button';item.onclick=action;return item;};
  const dialog=node('dialog');dialog.className='routine-dialog';dialog.setAttribute('aria-labelledby','vault-title');const content=node('div');content.className='dialog-form';const heading=node('div');heading.className='dialog-heading';const title=node('h2','비밀 저장소');title.id='vault-title';
  let busy=false,available=false,editing=null,version=0,scopeOnly=false,workspaceOptions=[],scopeBaseline='';
  const list=node('div'),error=node('p'),status=node('p'),form=node('form');list.className='routine-list';form.className='routine-editor';form.hidden=true;error.className='form-error';error.setAttribute('role','alert');status.className='field-help';status.setAttribute('role','status');
  function clear(){for(const input of form.querySelectorAll('input,textarea'))input.value='';editing=null;form.hidden=true;list.hidden=false;}
  function close(){if(busy)return;if(formDirty()&&!confirm('저장하지 않은 입력을 버릴까요?'))return;clear();dialog.close();}
  heading.append(title,button('닫기',close));
  const help=node('p','계정·비밀 값·카드 정보는 운영체제 암호화로 로컬에 저장합니다. 이름·유형·허용 사이트·수정 시각은 암호화하지 않습니다. 모델·대화·메모에 원문을 반환하지 않습니다. 직접 조작 중인 브라우저에서 입력칸을 선택하고 돌아온 뒤 매번 확인하고 입력하세요. 자동 제출·결제 실행은 지원하지 않습니다.');help.className='field-help';
  const browserSelect=node('select'),browserLabel=node('label','비밀을 입력할 직접 조작 브라우저');browserLabel.append(browserSelect);
  function field(text,type='text',maxLength=100){const label=node('label',text),input=node('input');input.type=type;input.maxLength=maxLength;input.autocomplete='off';input.spellcheck=false;label.append(input);form.append(label);return input;}
  const name=field('이름'),kind=node('select');name.required=true;const kindLabel=node('label','유형');for(const [value,text]of [['login','로그인 정보'],['secret','비밀 값'],['payment','결제 정보']]){const option=node('option',text);option.value=value;kind.append(option);}kindLabel.append(kind);form.append(kindLabel);const account=field('계정 · 선택 사항','text',1000),secret=field('비밀 값 · 기존 항목 교체 시 새 값 입력','password',16000);secret.required=true;
  const cardNumber=field('카드 번호 · 암호화 저장','password',32),cardholder=field('카드 명의','text',100),cardExpiry=field('유효기간','month',7);cardNumber.inputMode='numeric';
  const paymentHelp=node('p','보안코드는 저장하지 않습니다. 카드 입력은 필드별 확인 후 실행하며 결제를 제출하지 않습니다. iframe·선택 상자·특수 결제 입력칸은 직접 입력하세요.');paymentHelp.className='field-help';form.append(paymentHelp);
  const fieldNames={account:'계정',value:'비밀 값',cardNumber:'카드 번호',cardholder:'카드 명의',expiry:'유효기간 (MM/YY)'};
  function syncKind(){const payment=kind.value==='payment';for(const input of [account,secret])input.parentElement.hidden=scopeOnly||payment;secret.required=!scopeOnly&&!payment;for(const input of [cardNumber,cardholder,cardExpiry]){input.parentElement.hidden=scopeOnly||!payment;input.required=!scopeOnly&&payment;}paymentHelp.hidden=scopeOnly||!payment;}
  kind.onchange=syncKind;
  const origins=node('textarea'),originLabel=node('label','사용을 허용할 HTTPS 사이트 · 한 줄에 하나, 경로 제외');origins.rows=3;origins.maxLength=6200;origins.autocomplete='off';origins.spellcheck=false;originLabel.append(origins);form.append(originLabel);const originHelp=node('p','비워두면 사용할 사이트를 허용하지 않습니다. 정확한 사이트 출처만 지정하며 하위 도메인·다른 포트는 별도로 추가해야 합니다.');originHelp.className='field-help';form.append(originHelp);
  const targetChoices=node('fieldset');form.append(targetChoices);
  const scopeMode=node('select'),scopeLabel=node('label','선택한 작업 공간의 사용 기간');for(const [value,text]of [['turn','현재 에이전트 작업 · 최대 15분'],['once','현재 작업에서 필드 한 번 입력 · 최대 15분'],['preserve','기존 범위 유지 · 새 대상만 현재 작업'],['persistent','작업 공간 유지 · 이후 작업에도 허용']]){const option=node('option',text);option.value=value;scopeMode.append(option);}scopeLabel.append(scopeMode);form.append(scopeLabel);const scopeHelp=node('p','임시 범위는 작업 종료·앱 재시작·15분 경과 시 만료됩니다. 일회성 범위는 복호화 직전에 소진하며 이후 실패해도 자동 복구하지 않습니다. 계정과 비밀번호를 각각 입력하려면 각 입력을 별도로 허용하세요. 매번 입력 승인을 받습니다.');scopeHelp.className='field-help';form.append(scopeHelp);
  const messageOption=node('option','현재 사용자 메시지 · 최대 15분');messageOption.value='message';scopeMode.insertBefore(messageOption,scopeMode.options[1]);scopeHelp.append(document.createTextNode(' 메시지 범위는 현재 입력에만 연결되며 새 메시지·동료 인계의 전송 시도부터 만료됩니다. 이전 대화 내용의 모델 접근을 제거하는 기능은 아닙니다.'));
  function chosenTargets(){return [...targetChoices.querySelectorAll('input:checked')].map(input=>JSON.parse(input.value));}
  function scopeSnapshot(){return JSON.stringify([origins.value,scopeMode.value,chosenTargets()]);}
  function formDirty(){return !form.hidden&&(scopeSnapshot()!==scopeBaseline||!scopeOnly&&(!!secret.value||!!account.value||!!cardNumber.value||!!cardholder.value||!!cardExpiry.value||name.value!==(editing?.label||'')||kind.value!==(editing?.kind||'login')));}
  function renderTargets(selected=[]){
    scopeMode.value=editing?'preserve':'turn';
    targetChoices.replaceChildren(node('legend','사용을 허용할 작업 공간·에이전트'));
    const options=workspaceOptions.map(item=>({runId:item.runId,workerId:item.workerId,name:item.name||item.workerId}));
    for(const target of selected)if(!options.some(item=>item.runId===target.runId&&item.workerId===target.workerId))options.push({...target,name:'이전 작업 공간 · '+target.workerId});
    for(const target of options){
      const previous=selected.find(item=>item.runId===target.runId&&item.workerId===target.workerId),label=node('label'),input=node('input');label.className='check-row';input.type='checkbox';
      input.value=JSON.stringify(previous||{runId:target.runId,workerId:target.workerId});input.checked=!!previous;
      const expiry=previous?.turnId?' · '+(previous.messageScope?'현재 사용자 메시지 · ':'')+(previous.singleUse?'필드 한 번 입력 · ':'')+'임시 범위 기한 '+new Date(previous.expiresAt).toLocaleString('ko-KR')+' (대상 종료 시 조기 만료)':previous?' · 이후 작업에도 허용':'';
      label.append(input,document.createTextNode(target.name+expiry));targetChoices.append(label);
    }
    targetChoices.append(node('p','아무것도 선택하지 않으면 사용할 수 없습니다. 브라우저 작업 공간을 만든 뒤 목록을 새로고침하세요.'));
  }
  const actions=node('div');actions.className='dialog-actions';const save=node('button','암호화해 저장');save.type='submit';save.className='primary-button';actions.append(button('취소',()=>{if(busy)return;if(formDirty()&&!confirm('입력을 버릴까요?'))return;clear();}),save);form.append(actions);
  const create=button('새 비밀 항목',()=>edit(null));
  async function recoverLock(target){
    if(busy)return;busy=true;sync();error.textContent='';
    try{const result=await api('lock.recover',{target});await load();status.textContent=result.recovered?'남은 잠금을 복구했습니다. 이전 변경 결과를 확인한 뒤 필요한 작업을 다시 선택하세요.':result.canceled?'잠금 복구를 취소했습니다.':'복구할 파일 잠금이 없습니다.';}
    catch(reason){error.textContent=reason.message;}
    finally{busy=false;sync();}
  }
  const recovery=node('details');recovery.append(node('summary','비정상 종료 후 저장소 잠금 복구'),node('p','다른 앱과 이전 버전을 모두 종료한 뒤 사용하세요. 복구는 남은 파일 잠금만 보존용 이름으로 옮깁니다. 실패했던 저장이나 비밀 입력을 자동으로 반복하지 않습니다.'),button('비밀 항목 잠금 복구',()=>recoverLock('items')),button('사용 기록 잠금 복구',()=>recoverLock('audit')));
  const recoveryMarkers=node('details');recoveryMarkers.append(node('summary','복구 작업 자체가 비정상 종료된 경우'),node('p','비 Windows에서 잠금 복구 중 앱이 종료돼 복구 표식이 남은 경우에만 사용하세요. 이후 원래 잠금 복구를 다시 선택하세요.'),button('비밀 항목 복구 표식 해제',()=>recoverLock('items-recovery')),button('사용 기록 복구 표식 해제',()=>recoverLock('audit-recovery')));recovery.append(recoveryMarkers);
  const audit=node('details'),auditRows=node('div');audit.append(node('summary','최근 비밀 사용 기록 · 100개'),node('p','비밀 값·계정 원문은 기록하지 않습니다. 항목 이름·사이트·대상 작업·상태는 로컬에 남으며 항목 삭제 후에도 최근 기록은 유지됩니다. 인증된 팀 감사나 변경 불가능한 기록은 아닙니다.'),button('사용 기록 새로고침',loadHistory),auditRows);
  async function loadHistory(){const current=version;try{const items=await api('history');if(current!==version||!dialog.open)return;const labels={pending:'입력 전 대기 · 결과 미확인',approved:'승인 후 결과 미확인',canceled:'사용자 취소',failed:'입력 전 실패',inserted:'입력 완료',unknown:'입력 결과 미확인 · 브라우저 직접 확인'};auditRows.replaceChildren();for(const item of items){const row=node('p');row.textContent=new Date(item.createdAt).toLocaleString('ko-KR')+' · '+item.label+' · '+fieldNames[item.field]+' · '+(item.origin||'사이트 확인 전')+' · '+labels[item.status];auditRows.append(row);}if(!items.length)auditRows.append(node('p','사용 기록이 없습니다.'));}catch(reason){error.textContent=reason.message;}}
  function sync(){create.disabled=busy||!available;browserSelect.disabled=busy;for(const input of form.querySelectorAll('input,textarea,select,button'))input.disabled=busy||!available&&!scopeOnly;if(scopeOnly)for(const input of [name,kind,account,secret])input.disabled=true;for(const control of list.querySelectorAll('button'))control.disabled=busy||control.dataset.encrypted==='true'&&!available||control.dataset.use==='true'&&!browserSelect.value;}
  browserSelect.onchange=sync;
  function edit(item,onlyScope=false){if(busy||!available&&!onlyScope)return;clear();scopeOnly=onlyScope;editing=item;name.value=item?.label||'';kind.value=item?.kind||'login';origins.value=(item?.allowedOrigins||[]).join('\n');for(const input of [name,kind])input.parentElement.hidden=onlyScope;syncKind();save.textContent=onlyScope?'사용 범위만 저장':'암호화해 저장';renderTargets(item?.allowedTargets||[]);scopeBaseline=scopeSnapshot();form.hidden=false;list.hidden=true;sync();(onlyScope?origins:name).focus();}
  async function load(){
    const current=++version;status.textContent='저장소 상태를 확인하는 중…';
    try{
      const result=await api('list'),browsers=await window.room.browser('list').catch(()=>[]);if(current!==version||!dialog.open)return;
      workspaceOptions=browsers;
      const previous=browserSelect.value;browserSelect.replaceChildren();const none=node('option','직접 조작 브라우저를 선택하세요');none.value='';browserSelect.append(none);
      for(const browser of browsers.filter(item=>item.userControl&&!item.exited)){const option=node('option',browser.name||browser.workerId);option.value=JSON.stringify({runId:browser.runId,workerId:browser.workerId});browserSelect.append(option);}if([...browserSelect.options].some(option=>option.value===previous))browserSelect.value=previous;
      available=result.available;status.textContent=available?'운영체제 암호화 사용 가능 · 최대 100개':'안전한 운영체제 암호화를 사용할 수 없어 저장을 차단했습니다.';list.replaceChildren();
      for(const item of result.items){const row=node('section'),controls=node('div');row.className='routine-row';controls.className='detail-actions';row.append(node('h3',item.label),node('p',({login:'로그인 정보',payment:'결제 정보',secret:'비밀 값'}[item.kind])+' · '+new Date(item.updatedAt).toLocaleString('ko-KR')),node('p','허용 사이트: '+(item.allowedOrigins.join(', ')||'없음')),node('p','허용 작업 공간: '+item.allowedTargets.length+'개'));const replace=button('새 값으로 교체',()=>edit(item));replace.dataset.encrypted='true';controls.append(replace,button('사용 범위 변경',()=>edit(item,true)),button('삭제',()=>remove(item)));for(const field of item.kind==='payment'?['cardNumber','cardholder','expiry']:item.kind==='login'?['account','value']:['value']){const use=button(fieldNames[field]+' 입력',()=>useSecret(item,field));use.dataset.encrypted=use.dataset.use='true';controls.append(use);}row.append(controls);list.append(row);}
      if(!result.items.length)list.append(node('p','저장한 비밀 항목이 없습니다.'));sync();
    }catch(reason){if(current===version){available=false;status.textContent='저장소를 사용할 수 없습니다.';error.textContent=reason.message;sync();}}
  }
  async function useSecret(item,field){if(busy||!available||!browserSelect.value)return;busy=true;sync();error.textContent='';try{const result=await api('use',{id:item.id,expectedRevision:item.revision,field,...JSON.parse(browserSelect.value)});status.textContent=result.inserted?'입력했습니다. 브라우저에서 결과를 확인하고 필요한 절차를 직접 마친 뒤 자동화를 재개하세요.':'입력을 취소했습니다.';if(result.inserted&&result.auditSaved===false)error.textContent='입력은 완료됐지만 최종 사용 기록을 저장하지 못했습니다. 다시 입력하지 말고 브라우저를 확인하세요.';}catch(reason){error.textContent=reason.message;}finally{const notice=status.textContent;await load();if(available)status.textContent=notice;busy=false;sync();await loadHistory();}}
  async function remove(item){if(busy||!confirm(item.label+' 항목을 삭제할까요? 이 작업은 되돌릴 수 없습니다.'))return;busy=true;sync();try{await api('delete',{id:item.id,expectedRevision:item.revision});await load();}catch(reason){error.textContent=reason.message;}finally{busy=false;sync();}}
  form.onsubmit=async event=>{event.preventDefault();if(busy||!available&&!scopeOnly)return;busy=true;error.textContent='';sync();try{const params={id:editing?.id,expectedRevision:editing?.revision,allowedOrigins:origins.value.split(/[\s,]+/).filter(Boolean),allowedTargets:chosenTargets(),scopeMode:scopeMode.value};if(!scopeOnly){Object.assign(params,{label:name.value,kind:kind.value});if(kind.value==='payment')params.payment={number:cardNumber.value,holder:cardholder.value,expiry:cardExpiry.value};else Object.assign(params,{account:account.value,value:secret.value});}await api(scopeOnly?'scope':'save',params);clear();await load();}catch(reason){error.textContent=reason.message;}finally{busy=false;sync();}};
  content.append(heading,help,create,browserLabel,button('브라우저/목록 새로고침',load),status,list,form,audit,recovery,error);dialog.append(content);document.body.append(dialog);dialog.addEventListener('cancel',event=>{event.preventDefault();close();});dialog.addEventListener('close',()=>{version++;clear();});window.addEventListener('pagehide',clear);window.addEventListener('beforeunload',event=>{if(dialog.open&&(busy||formDirty())){event.preventDefault();event.returnValue='';}});
  const open=button('비밀 저장소',async()=>{if(dialog.open)return;clear();error.textContent='';dialog.showModal();await load();await loadHistory();});open.className='sidebar-link';document.querySelector('.workspace-tools').append(open);
})();
