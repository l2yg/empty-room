(() => {
  const api=(action,params={})=>window.room.request('workspace.external_action.'+action,params);
  const node=(tag,text)=>{const element=document.createElement(tag);if(text!==undefined)element.textContent=text;return element;};
  const button=(text,action)=>{const element=node('button',text);element.type='button';element.className='secondary-button';element.onclick=action;return element;};
  const dialog=node('dialog');dialog.className='routine-dialog';dialog.setAttribute('aria-labelledby','external-actions-title');
  const content=node('div');content.className='dialog-form';const heading=node('div');heading.className='dialog-heading';const title=node('h2','외부 작업 검토');title.id='external-actions-title';
  let busy=false,mutating=false,generation=0,cursor=null,items=[],selected=null,pageIndex=0,pageStarts=[null];
  const list=node('div'),detail=node('section'),error=node('p'),status=node('p');list.className='routine-list';detail.className='routine-editor';detail.hidden=true;error.className='form-error';error.setAttribute('role','alert');status.setAttribute('role','status');
  const labels={pending:'검토 대기',approved:'검토 완료 · 실행 전',executing:'외부 도구 실행 중',tool_completed:'도구 응답 완료 · 서비스 결과 확인 필요',tool_error:'도구 오류 응답 · 서비스 결과 확인 필요',not_dispatched:'호출 전 중단 · 외부 요청 없음',canceled:'취소',completed:'처리 완료 · 사용자 확인',unknown:'처리 결과 미확인 · 자동 재전송 안 함'},kinds={message:'메시지',publish:'게시',purchase:'구매'};
  function controls(){for(const element of content.querySelectorAll('button'))element.disabled=busy;pageBack.disabled=busy||pageIndex===0;more.disabled=busy||!cursor;closeButton.disabled=busy&&mutating;detailRefresh.hidden=!selected;}
  function close(){if(mutating)return;generation++;busy=false;selected=null;items=[];cursor=null;pageIndex=0;pageStarts=[null];list.replaceChildren();detail.replaceChildren();dialog.close();}
  const closeButton=button('닫기',close),detailRefresh=button('현재 작업 새로고침',()=>{if(selected&&!busy)review(selected.id);});detailRefresh.hidden=true;heading.append(title,detailRefresh,closeButton);
  const help=node('p','서비스·계정·대상·본문·구매 총액과 실제 도구 인수를 확인하세요. 검토 완료만으로 실행하지 않습니다. MCP 계획은 별도 실행 확인 후 연결된 도구를 한 번 호출하며, 계획이 없으면 대상 서비스에서 직접 처리하세요. 초안과 텍스트 응답은 일반 로컬 기록이므로 비밀번호·인증정보·카드번호를 넣지 마세요. 도구 응답은 실제 서비스 성공을 독립 확인한 증거가 아니며 인증된 팀 감사는 제공하지 않습니다.');help.className='field-help';
  const more=button('다음 기록 50개',()=>load(true)),pageBack=button('이전 기록 50개',()=>load(false,true)),navigation=node('div');navigation.className='dialog-actions';navigation.append(pageBack,more);more.hidden=true;
  function render(){
    list.replaceChildren();for(const item of items){const row=node('section');row.className='routine-row';row.append(node('h3',item.payload.title),node('p',kinds[item.payload.kind]+' · '+item.payload.service+' · '+labels[item.status]),button('초안·처리 기록 보기',()=>review(item.id)));list.append(row);}
    if(!items.length)list.append(node('p','외부 작업 초안이 없습니다. 대화에서 메시지·게시·구매 내용을 검토용 초안으로 요청하세요.'));more.hidden=!cursor;navigation.hidden=false;controls();
  }
  async function load(append=false,back=false){
    if(busy||append&&!cursor||back&&pageIndex===0)return;const index=back?pageIndex-1:append?pageIndex+1:0,start=back?pageStarts[index]:append?cursor:null,current=++generation;busy=true;controls();error.textContent='';status.textContent='기록을 불러오는 중…';
    try{const result=await api('list',start?{cursor:start}:{});if(current!==generation||!dialog.open)return;if(!append&&!back)pageStarts=[null];else pageStarts[index]=start;pageIndex=index;items=result.items;cursor=result.nextCursor;render();status.textContent=(index+1)+'페이지 · 최근 순 · '+items.length+'개';}
    catch(reason){if(current===generation){error.textContent=reason.message;status.textContent='불러오지 못했습니다. 현재 목록과 페이지는 유지합니다.';}}
    finally{if(current===generation){busy=false;controls();}}
  }
  async function review(id){
    if(busy)return;busy=true;controls();error.textContent='';const current=++generation;
    try{const item=await api('get',{id});if(current!==generation||!dialog.open)return;selected=item;items=items.map(value=>value.id===item.id?item:value);showDetail(item);status.textContent=labels[item.status];}
    catch(reason){if(current===generation)error.textContent=reason.message;}
    finally{if(current===generation){busy=false;controls();}}
  }
  function showDetail(item){
    detail.replaceChildren();detail.hidden=false;list.hidden=true;navigation.hidden=true;const draft=item.payload;
    detail.append(node('h3',draft.title),node('p',labels[item.status]),node('p','서비스: '+draft.service),node('p','계정: '+draft.account),node('p','대상: '+draft.destination));
    if(draft.kind==='purchase')detail.append(node('p','확인할 총액: '+draft.amount+' '+draft.currency));const body=node('pre',draft.body);body.className='file-text';detail.append(body);
    if(draft.execution){const plan=node('pre',JSON.stringify(draft.execution,null,2));plan.className='file-text';detail.append(node('h3','실제 호출할 MCP 도구와 인수'),node('p','위 설명과 인수의 대상·본문·금액이 일치하는지 확인하세요. 계정 표시는 설명이며 실제 인증 계정은 MCP 연결 설정을 따릅니다. 비밀 인수를 입력하지 마세요.'),plan);}
    if(item.resultSummary){const result=node('pre',item.resultSummary);result.className='file-text';detail.append(node('h3','텍스트 응답 · 최대 12,000자'),result);}
    const history=node('details');history.append(node('summary','처리 기록'));for(const entry of item.history)history.append(node('p',new Date(entry.at*1000).toLocaleString('ko-KR')+' · '+labels[entry.status]+(entry.evidence?' · '+entry.evidence:'')));detail.append(history);
    const actions=node('div');actions.className='dialog-actions';actions.append(button('목록',()=>{if(busy)return;selected=null;detail.replaceChildren();detail.hidden=true;list.hidden=false;render();}));
    if(item.status==='pending')actions.append(button('취소',()=>resolve('canceled')),button('내용 검토 완료',()=>resolve('approved')));
    if(item.status==='approved'){
      actions.append(button('작업 취소',()=>resolve('canceled')));
      if(item.executionMode==='mcp')actions.append(button('도구 인수 확인 후 한 번 실행',execute));
      else actions.append(button('직접 처리 결과 미확인',()=>resolve('unknown')),button('대상 서비스에서 직접 처리 완료',()=>resolve('completed')));
    }
    if(['tool_completed','tool_error','unknown'].includes(item.status)){actions.append(button('대상 서비스에서 처리 완료 확인',()=>resolve('completed')));if(item.status!=='unknown')actions.append(button('서비스 결과 미확인',()=>resolve('unknown')));}
    detail.append(actions);controls();
  }
  async function execute(){
    if(busy||!selected)return;const item=selected;busy=true;mutating=true;controls();error.textContent='';status.textContent='실행 확인 및 도구 응답 대기 중…';
    try{const result=await api('execute',{id:item.id,expectedRevision:item.revision});if(result.canceled===true){status.textContent='실행 확인을 취소했습니다. 외부 도구를 호출하지 않았습니다.';return;}selected=result;items=items.map(value=>value.id===result.id?result:value);showDetail(result);status.textContent=labels[result.status];}
    catch(reason){error.textContent=reason.message+' 실행을 반복하기 전에 기록을 새로고침하고 대상 서비스에서 처리 여부를 확인하세요.';}
    finally{busy=false;mutating=false;controls();}
  }
  async function resolve(decision){
    if(busy||!selected)return;const item=selected;busy=true;mutating=true;controls();error.textContent='';
    try{const result=await api('resolve',{id:item.id,expectedRevision:item.revision,decision});if(result.canceled===true){status.textContent='확인을 취소했습니다.';return;}selected=result;items=items.map(value=>value.id===result.id?result:value);showDetail(result);status.textContent=labels[result.status];}
    catch(reason){error.textContent=reason.message;}
    finally{busy=false;mutating=false;controls();}
  }
  content.append(heading,help,button('처음부터 새로고침',()=>{if(busy)return;selected=null;detail.hidden=true;list.hidden=false;navigation.hidden=false;load();}),status,list,navigation,detail,error);dialog.append(content);document.body.append(dialog);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  window.addEventListener('beforeunload',event=>{if(mutating&&dialog.open){event.preventDefault();event.returnValue='';}});
  const launch=button('외부 작업 검토',()=>{if(dialog.open)return;detail.hidden=true;list.hidden=false;dialog.showModal();load();});launch.className='sidebar-link';document.querySelector('.workspace-tools').append(launch);
  window.room.subscribe(event=>{if(event.type==='workspace.updated'&&event.kind==='external_action'&&dialog.open&&!busy){if(selected){if(event.item?.id===selected.id)status.textContent='이 작업의 상태가 변경됐습니다. 현재 작업 새로고침으로 최신 기록을 확인하세요.';}else if(pageIndex>0)status.textContent='외부 작업 기록이 변경됐습니다. 최신 기록은 처음부터 새로고침으로 확인하세요.';else load();}});
})();
