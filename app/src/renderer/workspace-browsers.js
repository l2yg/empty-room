(() => {
  const node=(tag,text)=>{const value=document.createElement(tag);if(text!==undefined)value.textContent=text;return value;};
  const button=(text,action)=>{const value=node('button',text);value.type='button';value.className='secondary-button';value.onclick=action;return value;};
  const dialog=node('dialog');dialog.className='routine-dialog';dialog.setAttribute('aria-labelledby','browser-workspaces-title');
  const content=node('div');content.className='dialog-form';const heading=node('div');heading.className='dialog-heading';const title=node('h2','브라우저 작업 공간');title.id='browser-workspaces-title';heading.append(title,button('닫기',()=>dialog.close()));
  const hint=node('p','로그인이나 직접 입력이 필요하면 직접 조작으로 전환하세요. 자동화 연결을 끊고 새 조작 요청을 막습니다. 이미 전달된 동작은 취소되지 않을 수 있습니다.');hint.className='field-help';
  const status=node('p'),error=node('p'),list=node('div');status.className='field-help';status.setAttribute('role','status');error.className='form-error';error.setAttribute('role','alert');list.className='routine-list';
  let version=0,busy=false;const recordings=new Map();
  async function load(){
    const current=++version;status.textContent='브라우저 목록을 불러오는 중…';
    try{
      const sessions=await window.room.browser('list');if(current!==version)return;list.replaceChildren();
      for(const session of sessions){
        const row=node('section');row.className='routine-row';
        const label=node('h3',session.name||session.workerId||'브라우저'),state=node('p',session.exited?'브라우저 종료 · 사용자 복구 필요':session.userControl?'직접 조작 중 · 자동화 연결 차단':'자동 작업 연결 가능');state.className='field-help';
        const actions=node('div');actions.className='detail-actions';
        if(session.exited)actions.append(button('브라우저 복구',()=>act('recover',session)));
        else{actions.append(button('창 열기',()=>act('show',session)));if(session.browserHandoffPending)actions.append(node('p','사용자 인계 카드에서 완료하고 재개 또는 취소를 선택하세요.'));else actions.append(button(session.userControl?'자동 작업 재개':'직접 조작',()=>act(session.userControl?'resume':'takeover',session)));}
        if(!session.exited){
          if(session.demonstrationPending)actions.append(button('시연 기록 가져오기',()=>record('stop',session)),button('기록 버리기',()=>record('discard',session)));
          else if(session.userControl)actions.append(button('시연 기록 시작',()=>record('start',session)));
        }
        row.append(label,state);if(session.persistent){const note=node('p','이 작업 공간의 로그인 프로필은 앱 종료 후에도 보관합니다.');note.className='field-help';row.append(note);}row.append(actions);
        const key=JSON.stringify([session.runId,session.workerId]),trace=recordings.get(key);
        if(trace){const output=node('pre',trace.steps.length?trace.steps.join('\n'):'수집한 행동이 없습니다.');output.className='file-text';row.append(output,node('p','종료 이유 · '+({ 'time-limit':'2분 한도','step-limit':'30단계 한도','page-ended':'페이지 종료','origin-changed':'다른 사이트로 이동','recording-unavailable':'새 페이지 기록 연결 실패','automation-resumed':'자동화 재개','user-stopped':'사용자 중지','no-recording':'기록 없음'}[trace.reason]||'기록 종료')));if(trace.steps.length)row.append(button('시연 단계로 가져오기',()=>{const detail={steps:trace.steps,accepted:false};window.dispatchEvent(new CustomEvent('workspace:demonstration-recorded',{detail}));if(detail.accepted){recordings.delete(key);dialog.close();}else error.textContent='스킬의 시연 편집 상태를 확인하고 다시 가져오세요.';}));}
        if(trace)row.append(button('가져온 기록 버리기',()=>{if(confirm('가져온 시연 행동 기록을 버릴까요?')){recordings.delete(key);load();}}));
        list.append(row);
      }
      status.textContent=sessions.length?sessions.length+'개 작업 공간 · 복구 후에는 직접 조작 상태로 열립니다.':'현재 열린 내장 브라우저가 없습니다.';
      for(const input of list.querySelectorAll('button'))input.disabled=busy;
    }catch(reason){if(current===version){status.textContent='';error.textContent=reason.message;}}
  }
  async function act(action,session){if(busy)return;busy=true;error.textContent='';for(const input of list.querySelectorAll('button'))input.disabled=true;try{await window.room.browser(action,{runId:session.runId,workerId:session.workerId});}catch(reason){error.textContent=reason.message;}finally{busy=false;await load();}}
  async function record(action,session){if(busy)return;if(action==='discard'&&!confirm('수집한 시연 행동 기록을 버릴까요?'))return;busy=true;error.textContent='';for(const input of list.querySelectorAll('button'))input.disabled=true;try{const result=await window.room.browser('demonstration-'+action,{runId:session.runId,workerId:session.workerId});const key=JSON.stringify([session.runId,session.workerId]);if(action==='stop')recordings.set(key,result);if(action==='discard')recordings.delete(key);}catch(reason){error.textContent=reason.message;}finally{busy=false;await load();}}
  content.append(heading,hint,node('p','시연 기록은 시작한 사이트와 같은 출처의 페이지에서 클릭/변경 대상 이름을 최대 2분·30단계 수집합니다. 입력값·키 입력은 수집하지 않으며 다른 사이트 이동이나 자동화 재개 시 중지합니다. 대상 이름에 민감한 정보가 없는지 확인하고 가져온 단계를 검토하세요. 앱/브라우저 종료 전 가져오지 않은 기록은 보존되지 않습니다.'),button('새로고침',load),status,list,error);dialog.append(content);document.body.append(dialog);
  const open=button('브라우저 작업 공간',()=>{dialog.showModal();error.textContent='';load();});open.className='sidebar-link';document.querySelector('.workspace-tools').append(open);
  window.room.subscribe(event=>{if(event.type==='browser.changed'&&dialog.open)load();});
  window.addEventListener('workspace:browser-open',()=>{if(!dialog.open)dialog.showModal();error.textContent='';load();});
})();
