(() => {
  const node=(tag,text)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;return item;};
  const button=(text,action)=>{const item=node('button',text);item.type='button';item.className='secondary-button';item.onclick=action;return item;};
  const dialog=node('dialog'),content=node('div'),heading=node('div'),title=node('h2','영구 명령 규칙');dialog.className='routine-dialog';content.className='dialog-form';heading.className='dialog-heading';title.id='command-rules-title';dialog.setAttribute('aria-labelledby',title.id);
  let busy=false,version=0,revision=null,baseline='';
  const audit=node('details'),auditRows=node('div');audit.append(node('summary','최근 규칙 변경 기록 · 200개'),node('p','시각·규칙 개수·저장 상태만 표시합니다. 명령 인수는 기록하지 않으며 인증된 팀 감사나 변경 불가능한 기록은 아닙니다.'),auditRows);
  const rows=node('div'),sources=node('details'),sourceRows=node('div'),status=node('p'),error=node('p'),form=node('form');rows.className='routine-list';form.className='routine-editor';status.className='field-help';status.setAttribute('role','status');error.className='form-error';error.setAttribute('role','alert');
  const controls=[];
  const apply=button('저장된 규칙으로 새 연결 준비',async()=>{
    if(busy||revision===null)return;
    if(dirty()){error.textContent='작성 중인 규칙을 먼저 저장하거나 목록을 다시 읽어주세요.';return;}
    busy=true;sync();error.textContent='';
    try{const result=await window.room.request('workspace.rules.reload',{revision});if(result.connectionReady)status.textContent='새 실행 연결을 준비했습니다. 규칙별 실제 적용 결과는 미확인입니다.';}
    catch(reason){error.textContent=reason.message;}
    finally{busy=false;sync();}
  });controls.push(apply);
  function snapshot(){return JSON.stringify([...rows.children].map(row=>[row.dataset.id,...[...row.querySelectorAll('input,textarea,select')].map(input=>input.value)]));}
  const dirty=()=>revision!==null&&snapshot()!==baseline;
  function close(){if(busy||dirty()&&!confirm('저장하지 않은 규칙을 버릴까요?'))return;dialog.close();}
  heading.append(title,button('닫기',close));
  function add(rule={id:crypto.randomUUID(),pattern:[],decision:'prompt',justification:''}){
    const row=node('section'),patternLabel=node('label','명령 접두어 · 인수별 JSON 배열'),pattern=node('textarea'),decisionLabel=node('label','일치할 때 처리'),decision=node('select'),reasonLabel=node('label','이유 · 선택 사항'),reason=node('input');row.className='routine-row';row.dataset.id=rule.id;
    pattern.rows=2;pattern.maxLength=10000;pattern.value=JSON.stringify(rule.pattern);pattern.required=true;pattern.spellcheck=false;pattern.dataset.field='pattern';patternLabel.append(pattern);
    for(const [value,text]of [['prompt','매번 확인'],['forbidden','차단'],['allow','확인 없이 샌드박스 밖 실행 허용']]){const option=node('option',text);option.value=value;decision.append(option);}decision.value=rule.decision;decision.dataset.field='decision';decisionLabel.append(decision);
    reason.maxLength=1000;reason.value=rule.justification;reason.dataset.field='justification';reasonLabel.append(reason);
    row.append(patternLabel,decisionLabel,reasonLabel,button('규칙 삭제',()=>{if(!busy)row.remove();}));rows.append(row);
  }
  function sync(){for(const control of [...controls,...form.querySelectorAll('input,textarea,select,button')])control.disabled=busy||revision===null;dialog.setAttribute('aria-busy',String(busy));}
  async function load(discard=true){
    if(busy||discard&&dirty()&&!confirm('작성 중인 규칙을 버리고 다시 읽을까요?'))return;
    busy=true;sync();error.textContent='';const current=++version;
    try{
      const [result,history]=await Promise.all([window.room.request('workspace.rules.list'),window.room.request('workspace.rules.history')]);if(current!==version||!dialog.open)return;
      auditRows.replaceChildren();for(const item of history)auditRows.append(node('p',new Date(item.at).toLocaleString('ko-KR')+' · '+item.count+'개 · '+({pending:'저장 시작 · 결과 미확인',saved:'파일 저장 완료 · 실행 반영 별도',unknown:'저장 결과 미확인'}[item.status])));if(!history.length)auditRows.append(node('p','변경 기록이 없습니다.'));
      revision=result.managed?.revision||null;rows.replaceChildren();for(const rule of result.managed?.rules||[])add(rule);baseline=snapshot();
      sourceRows.replaceChildren();for(const file of result.files){const details=node('details');details.append(node('summary',file.name),node('pre',file.error||file.text));sourceRows.append(details);}status.textContent=result.error||'사용자 공통 규칙입니다. 저장 후 새 실행 연결부터 적용하며 다른 규칙 파일은 그대로 유지합니다.';if(result.truncated)status.textContent+=' 원본 파일은 처음 50개만 표시합니다.';
    }catch(reason){error.textContent=reason.message;}
    finally{busy=false;sync();}
  }
  const addButton=button('규칙 추가',()=>{if(!busy&&rows.children.length<100)add();}),refresh=button('목록 새로고침',()=>load()),save=node('button','규칙 검토 후 저장');save.type='submit';save.className='primary-button';controls.push(addButton);form.append(rows,addButton,save);
  form.onsubmit=async event=>{
    event.preventDefault();if(busy||revision===null)return;busy=true;sync();error.textContent='';let saved=false,auditWarning=false;
    try{const rules=[...rows.children].map(row=>({id:row.dataset.id,pattern:JSON.parse(row.querySelector('[data-field="pattern"]').value),decision:row.querySelector('[data-field="decision"]').value,justification:row.querySelector('[data-field="justification"]').value}));const result=await window.room.request('workspace.rules.save',{rules,revision});saved=result.saved===true;auditWarning=saved&&result.auditSaved===false;}
    catch(reason){error.textContent=reason instanceof SyntaxError?'명령 접두어를 문자열 JSON 배열로 입력해주세요.':reason.message;}
    finally{busy=false;sync();}if(saved)await load(false);if(auditWarning)error.textContent='규칙 파일은 저장했지만 최종 변경 기록을 저장하지 못했습니다. 중복 저장 전에 목록을 확인하세요.';
  };
  sources.append(node('summary','기존 사용자 규칙 원문 · 읽기 전용'),node('p','원문에 명령 인수나 개인정보가 포함될 수 있습니다. 모델에 자동 전송하지 않습니다. 프로젝트/팀/관리자 계층과 현재 연결의 유효 규칙 전체를 보여주는 목록은 아닙니다.'),sourceRows);
  content.append(heading,node('p','접두어는 명령과 인수를 순서대로 지정합니다. 예: ["git","status"]. 허용 규칙은 샌드박스 밖 실행에 영향을 줍니다. 비밀번호·토큰을 규칙에 넣지 마세요. 관리 파일 외의 기존 규칙은 원문을 보존합니다.'),refresh,status,form,apply,sources,audit,error);dialog.append(content);document.body.append(dialog);
  const open=button('영구 명령 규칙',()=>{if(!dialog.open){dialog.showModal();load(false);}});open.className='sidebar-link';document.querySelector('.workspace-tools').append(open);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});dialog.addEventListener('close',()=>{version++;revision=null;rows.replaceChildren();sourceRows.replaceChildren();});
  window.addEventListener('beforeunload',event=>{if(dialog.open&&(busy||dirty())){event.preventDefault();event.returnValue='';}});
})();
