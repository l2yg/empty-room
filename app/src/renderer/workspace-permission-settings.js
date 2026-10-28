(() => {
  const provider=document.querySelector('#agent-provider'),reference=document.querySelector('#agent-communicate').parentElement;
  const label=document.createElement('label'),input=document.createElement('input'),help=document.createElement('p');label.className='check-row';input.type='checkbox';input.id='agent-permissions';help.className='field-help';help.id='agent-permissions-help';input.setAttribute('aria-describedby',help.id);
  label.append(input,document.createTextNode('추가 권한 요청 도구 · 실험'));reference.before(label,help);
  function sync(){input.disabled=provider.value!=='codex';help.textContent=input.disabled?'Codex 구독 연결에서 지원합니다.':'제공자가 개발 중인 기능입니다. 켜면 네트워크·파일 접근을 별도 카드로 요청할 수 있습니다. 권한은 직접 선택해야 하며, 변경한 설정은 다음 작업부터 적용됩니다.';}
  provider.addEventListener('change',sync);
  window.addEventListener('workspace:agent-editor',event=>{input.checked=event.detail?.requestPermissions===true;sync();});sync();
})();
