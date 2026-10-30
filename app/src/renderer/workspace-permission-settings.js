(() => {
  const provider=document.querySelector('#agent-provider'),reference=document.querySelector('#agent-communicate').parentElement;
  const label=document.createElement('label'),input=document.createElement('input'),help=document.createElement('p');label.className='check-row';input.type='checkbox';input.id='agent-permissions';help.className='field-help';help.id='agent-permissions-help';input.setAttribute('aria-describedby',help.id);
  label.append(input,document.createTextNode('추가 권한 요청 도구 · 실험'));reference.before(label,help);
  const shellLabel=document.createElement('label'),shellInput=document.createElement('input'),shellHelp=document.createElement('p');shellLabel.className='check-row';shellInput.type='checkbox';shellInput.id='agent-shell-tools';shellInput.checked=true;shellHelp.className='field-help';shellHelp.id='agent-shell-tools-help';shellInput.setAttribute('aria-describedby',shellHelp.id);shellLabel.append(shellInput,document.createTextNode('네이티브 셸 명령 도구 사용'));shellHelp.textContent='Codex에서 끄면 다음 작업의 셸 명령 도구를 제외합니다. 켜도 제공자 정책이 허용한 범위만 사용합니다. 파일 수정 도구·MCP·브라우저 도구를 차단하는 설정은 아닙니다.';reference.before(shellLabel,shellHelp);
  function sync(){input.disabled=provider.value!=='codex';shellInput.disabled=provider.value!=='codex';help.textContent=input.disabled?'Codex 구독 연결에서 지원합니다.':'제공자가 개발 중인 기능입니다. 켜면 읽기 전용으로 시작하고 네트워크·배정된 개별 파일 쓰기를 이번 작업의 추가 권한 카드로 요청합니다. 범위가 없는 명령 승인은 차단합니다. 설정은 다음 작업부터 적용되며 전체 소유권 강제를 보장하지 않습니다.';}
  provider.addEventListener('change',sync);
  window.addEventListener('workspace:agent-editor',event=>{input.checked=event.detail?.requestPermissions===true;shellInput.checked=event.detail?.shellTools!==false;sync();});sync();
})();
