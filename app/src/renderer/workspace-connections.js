(() => {
  const api=(method,params={})=>window.room.request(method,params),node=(tag,cls,text)=>{const element=document.createElement(tag);element.className=cls||'';if(text!==undefined)element.textContent=text;return element;};
  const button=(text,action)=>{const element=node('button','secondary-button',text);element.type='button';element.onclick=action;return element;};
  const message=reason=>String(reason?.message||reason).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
  const launch=button('외부 도구 연결',async()=>{dialog.showModal();if(await loadScopes())load();});launch.id='connections-open';launch.className='sidebar-link';document.querySelector('.workspace-tools').append(launch);
  const dialog=node('dialog','routine-dialog');dialog.id='connections-dialog';dialog.setAttribute('aria-labelledby','connections-title');
  const content=node('div','dialog-form'),heading=node('div','dialog-heading'),title=node('h2','','외부 도구 연결');title.id='connections-title';heading.append(title,button('닫기',()=>dialog.close()));
  const description=node('p','field-help','Codex 실행 서버에 설정된 MCP 연결입니다. 인증 상태와 실행 연결 상태를 따로 표시합니다. 연결 설정에서 추가·편집할 수 있으며 인증 원문과 영구 권한 규칙 편집은 별도입니다.');
  const notice=node('p','field-help'),error=node('p','form-error'),list=node('div','routine-list');notice.setAttribute('role','status');error.setAttribute('role','alert');
  const scopeLabel=node('label','','조회 범위'),scope=node('select');scope.id='connection-scope';scopeLabel.append(scope);
  const scopeHint=node('p','field-help','설정 전체는 공통 설정, 대화 에이전트는 현재 실행 중인 앱의 해당 대화 연결을 조회합니다.');
  const refresh=button('새로고침',()=>load()),reconnect=button('연결 다시 불러오기',async()=>{
    reconnect.disabled=true;error.textContent='';notice.textContent='실행 서버에 연결 갱신을 요청하는 중…';
    try{await api('workspace.mcp.reload');notice.textContent='설정을 다시 읽고 열린 대화의 갱신을 요청했습니다. 다음 작업에서 적용될 수 있으며, 연결 성공 여부는 상태를 확인하세요.';await load(false);}
    catch(reason){error.textContent=message(reason);notice.textContent='일부 연결은 이미 갱신됐을 수 있습니다. 새로고침으로 확인하세요.';}
    finally{reconnect.disabled=false;}
  }),actions=node('div','detail-actions');actions.append(refresh,reconnect);
  let version=0,scopeVersion=0,scopeConversation=null,items=[];
  actions.append(button('연결 설정',()=>window.dispatchEvent(new Event('workspace:mcp-config-open'))));
  async function loadScopes(){const current=++scopeVersion,conversation=document.querySelector('#composer').dataset.conversationId,previous=scopeConversation===conversation?scope.value:'';scope.disabled=true;error.textContent='';
    try{const snapshot=await api('workspace.snapshot');if(current!==scopeVersion)return false;const chat=conversation?snapshot.conversations.find(item=>item.id===conversation):null;if(conversation&&!chat)throw new Error('현재 대화 정보를 찾을 수 없습니다. 대화를 다시 선택해주세요.');scopeConversation=conversation;const all=node('option','','설정 전체');all.value='';scope.replaceChildren(all);
      for(const id of chat?.members||[]){const agent=snapshot.agents.find(item=>item.id===id),option=node('option','','현재 대화 · '+(agent?.name||'에이전트'));option.value=id;scope.append(option);}if([...scope.options].some(option=>option.value===previous))scope.value=previous;return true;
    }catch(reason){if(current===scopeVersion)error.textContent=message(reason);return false;}finally{if(current===scopeVersion)scope.disabled=false;}
  }
  scope.onchange=()=>{items=[];list.replaceChildren();load();};
  const authLabels={unknown:'인증 상태 미확인',unsupported:'별도 OAuth 없음',notLoggedIn:'OAuth 로그인 안 됨',bearerToken:'토큰 인증 설정됨',oAuth:'OAuth 인증 정보 있음'};
  const statusLabels={notStarted:'실행 연결 전',starting:'연결 중',connected:'실행 연결됨',authenticationRequired:'다시 로그인 필요',failed:'연결 실패',cancelled:'연결 취소',disabled:'사용 안 함',ready:'시작 완료'};
  function render(){
    list.replaceChildren();
    for(const item of items){
      const row=node('section','routine-row'),heading=node('div','routine-heading'),copy=node('div','row-copy');copy.append(node('strong','',item.name),node('small','',item.origin||'로컬 또는 주소 미제공'));heading.append(copy);row.append(heading);
      row.append(node('p','detail-path',(authLabels[item.authStatus]||'인증 상태 미확인')+' · '+(statusLabels[item.runtimeStatus]||'실행 연결 상태 미확인')));
      if(item.discoveryFailed)row.append(node('p','form-error','도구 목록을 가져오지 못했습니다. 인증과 연결 상태를 확인한 뒤 새로고침하세요.'));
      const detail=node('details','routine-history');detail.append(node('summary','','발견한 도구 · '+item.toolCount));
      const tools=node('ul','connection-tools');for(const name of item.tools)tools.append(node('li','',name));detail.append(tools);if(item.toolsTruncated)detail.append(node('p','detail-path','처음 500개 도구만 표시합니다.'));row.append(detail);
      if(item.authStatus==='notLoggedIn'||item.authStatus==='oAuth'||item.reauthenticationRequired){
        const login=button(item.loginPending?'브라우저에서 인증 대기':item.authStatus==='oAuth'?'다시 로그인':'로그인',async()=>{
          login.disabled=true;error.textContent='';notice.textContent='';try{await api('workspace.mcp.login',{name:item.name,...(scope.value?{conversationId:scopeConversation,agentId:scope.value}:{})});notice.textContent='브라우저에서 인증을 완료해주세요. 인증은 최대 5분 동안 기다립니다.';await load(false);}catch(reason){error.textContent=message(reason);login.disabled=false;}
        });login.disabled=item.loginPending;row.append(login);
      }
      list.append(row);
    }
    if(!items.length)list.append(node('p','detail-path','실행 서버가 반환한 외부 도구 연결이 없습니다.'));
  }
  async function load(clear=true){const current=++version,params=scope.value?{conversationId:scopeConversation,agentId:scope.value}:{};refresh.disabled=true;error.textContent='';if(clear)notice.textContent='연결과 도구 목록 확인 중…';try{const result=await api('workspace.mcp.list',params);if(current!==version)return;items=result;render();if(clear)notice.textContent=items.length+'개 연결을 확인했습니다. 도구 목록만으로 실행 성공을 보장하지 않습니다.';}catch(reason){if(current===version){items=[];list.replaceChildren();error.textContent=message(reason);notice.textContent='선택한 범위의 목록을 확인하지 못했습니다.';}}finally{if(current===version)refresh.disabled=false;}}
  window.addEventListener('workspace:conversation-selected',async()=>{if(!dialog.open)return;++version;items=[];list.replaceChildren();if(await loadScopes())load();});
  window.room.subscribe(event=>{
    if(!dialog.open)return;
    if(event.type==='workspace.mcp.login'){notice.textContent=event.success?'인증 완료 알림을 받았습니다. 연결 다시 불러오기를 누르면 열린 대화에도 갱신을 요청합니다.':'인증을 완료하지 못했습니다. 다시 로그인해주세요.';load(false);}
    if(event.type==='workspace.mcp.status')notice.textContent='연결 상태가 변경됐습니다. 새로고침으로 확인하세요.';
    if(event.type==='workspace.provider'&&event.connected===false){++version;refresh.disabled=false;notice.textContent='실행 서버 연결이 끊겼습니다. 새로고침으로 다시 연결하세요.';}
  });
  content.append(heading,description,scopeLabel,scopeHint,actions,notice,list,error);dialog.append(content);document.body.append(dialog);
})();
