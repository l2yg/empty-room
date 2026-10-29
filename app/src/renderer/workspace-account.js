(() => {
  const api=(action,params={})=>window.room.request('workspace.provider.'+action,params);
  const node=(tag,text)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;return item;};
  const button=(text,action)=>{const item=node('button',text);item.type='button';item.className='secondary-button';item.onclick=action;return item;};
  const dialog=node('dialog'),content=node('div'),heading=node('div'),title=node('h2','구독 계정');
  dialog.className='routine-dialog';dialog.setAttribute('aria-labelledby','account-title');title.id='account-title';content.className='dialog-form';heading.className='dialog-heading';
  let busy=false,version=0,account=null;
  const close=button('닫기',()=>{if(!busy)dialog.close();});heading.append(title,close);
  const status=node('p'),error=node('p'),actions=node('div');status.className='field-help';status.setAttribute('role','status');error.className='form-error';error.setAttribute('role','alert');actions.className='detail-actions';
  const login=button('ChatGPT 구독으로 로그인',()=>change('login'));
  const device=button('기기 코드로 로그인',()=>change('login',{mode:'device'}));
  const reopen=button('로그인 안내 다시 열기',()=>change('login'));
  const challenge=node('section'),code=node('output');challenge.hidden=true;code.setAttribute('aria-label','일회용 기기 로그인 코드');challenge.append(node('h3','브라우저에 입력할 코드'),code,node('p','공식 로그인 페이지에만 직접 입력하세요. 코드는 대화·메모·파일에 저장하지 않으며 이 화면을 닫으면 지웁니다.'));
  const cancel=button('진행 중인 로그인 취소',()=>change('login.cancel'));
  const logout=button('계정 연결 해제',()=>change('logout'));
  const refresh=button('상태 새로고침',()=>load());
  const recover=button('인증 연결 복구',()=>change('recover'));
  function sync(){
    close.disabled=busy;refresh.disabled=busy;
    login.hidden=!!account?.signedIn;cancel.hidden=!account?.loginPending;logout.hidden=!account?.accountType;
    device.hidden=login.hidden;reopen.hidden=!account?.loginPending;
    login.disabled=busy||!account||account.loginPending||account.loginUncertain||account.changing;
    device.disabled=login.disabled;reopen.disabled=busy||!account?.loginPending||account.loginUncertain||account.changing;
    cancel.disabled=busy||!account?.loginPending||account.loginUncertain||account.changing;
    logout.disabled=busy||!account||account.loginPending||account.loginUncertain||account.changing;
    recover.disabled=busy||!!account?.changing;
    dialog.setAttribute('aria-busy',String(busy));
  }
  async function load(){
    const current=++version;refresh.disabled=true;
    try{
      const result=await api('status');if(current!==version||!dialog.open)return;
      account=result;
      status.textContent=result.signedIn?'구독 연결됨'+(result.accountLabel?' · '+result.accountLabel:''):result.accountType?'구독 이외의 인증이 설정돼 있습니다. 구독 계정으로 다시 연결해주세요.':'구독 계정이 연결되지 않았습니다.';
      if(result.loginPending)status.textContent+=' 브라우저 로그인 완료를 기다리는 중입니다.';
      if(result.loginUncertain)status.textContent+=' 인증 요청 결과가 미확인 상태입니다. 인증 연결 복구 후 현재 계정을 다시 확인하세요.';
      if(!result.loginPending||result.loginUncertain){code.textContent='';challenge.hidden=true;}
      sync();
    }catch(reason){if(current===version&&dialog.open){account=null;code.textContent='';challenge.hidden=true;error.textContent=reason.message;status.textContent='계정 상태를 확인하지 못했습니다.';sync();}}
  }
  async function change(action,params={}){
    if(busy)return;busy=true;error.textContent='';sync();
    try{const result=await api(action,params);if(action==='login'&&result.mode==='device'&&typeof result.userCode==='string'){code.textContent=result.userCode;challenge.hidden=false;}}
    catch(reason){error.textContent=reason.message;}
    finally{busy=false;await load();sync();}
  }
  actions.append(login,device,reopen,cancel,logout,refresh,recover);
  content.append(heading,status,challenge,node('p','연결 해제 후 다시 로그인해 계정을 바꿀 수 있습니다. 현재는 계정 하나를 사용하며 여러 계정의 동시 보관·전환은 지원하지 않습니다.'),node('p','Codex 공통 인증을 사용하는 다른 앱·CLI에도 영향을 줄 수 있습니다. 프로젝트·대화·설정은 유지하며, 다른 계정으로 대화를 재개하면 기존 맥락이 그 계정으로 전달될 수 있습니다. 실행 중인 작업과 승인을 먼저 마쳐주세요.'),actions,error);
  dialog.append(content);document.body.append(dialog);
  document.querySelector('#provider-open').onclick=()=>{if(dialog.open)return;account=null;error.textContent='';status.textContent='계정 상태를 확인하는 중…';dialog.showModal();sync();load();};
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>{version++;account=null;code.textContent='';challenge.hidden=true;});
  window.addEventListener('pagehide',()=>{code.textContent='';challenge.hidden=true;});
  window.room.subscribe(event=>{if(event.type==='workspace.provider'&&dialog.open&&!busy)load();});
})();
