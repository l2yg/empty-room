(() => {
  const $=id=>document.getElementById(id),api=(method,params={})=>window.room.request(method,params);
  function node(tag,className,text){const element=document.createElement(tag);element.className=className||'';if(text!==undefined)element.textContent=text;return element;}
  function button(text,action){const element=node('button','secondary-button',text);element.type='button';element.onclick=action;return element;}
  const launch=button('프로젝트 메모리',()=>{dialog.showModal();stopEdit();error.textContent='';load();});launch.id='memory-open';launch.className='sidebar-link';$('legacy-open').before(launch);
  const dialog=node('dialog','routine-dialog');dialog.id='memory-dialog';dialog.setAttribute('aria-labelledby','memory-title');
  const content=node('div','dialog-form'),heading=node('div','dialog-heading'),title=node('h2','','프로젝트 메모리');title.id='memory-title';heading.append(title,button('닫기',()=>dialog.close()));
  const agentLabel=node('label','','프로젝트 담당 에이전트'),agentSelect=node('select');agentSelect.id='memory-agent';agentLabel.append(agentSelect);
  const scope=node('p','detail-path'),toolbar=node('div','detail-actions'),searchLabel=node('label','','메모 검색'),query=node('input');query.type='search';query.id='memory-search';query.maxLength=500;query.placeholder='키·내용 검색';searchLabel.append(query);
  const list=node('div','routine-list'),error=node('p','form-error');error.setAttribute('role','alert');
  const form=node('form','routine-editor');form.hidden=true;
  const keyLabel=node('label','','메모 키'),key=node('input');key.id='memory-key';key.required=true;key.maxLength=160;keyLabel.append(key);
  const bodyLabel=node('label','','기억할 내용'),body=node('textarea');body.id='memory-body';body.rows=8;body.required=true;body.maxLength=8000;bodyLabel.append(body);
  const save=node('button','primary-button','저장');save.type='submit';const actions=node('div','dialog-actions');actions.append(button('취소',stopEdit),save);form.append(keyLabel,bodyLabel,actions);
  let profiles=[],editorScope=null,loadVersion=0,searchVersion=0,debounce;
  function selected(){return profiles.find(agent=>agent.id===agentSelect.value);}
  function parameters(agent=selected()){return {agentId:agent?.id,expectedProjectRoot:agent?.projectRoot};}
  function stopEdit(){form.hidden=true;list.hidden=false;toolbar.hidden=false;searchLabel.hidden=false;agentSelect.disabled=!profiles.length;query.disabled=false;for(const element of toolbar.children)element.disabled=false;key.value='';body.value='';editorScope=null;}
  function edit(item,agent){editorScope=parameters(agent);form.hidden=false;list.hidden=true;toolbar.hidden=true;searchLabel.hidden=true;agentSelect.disabled=true;query.disabled=true;for(const element of toolbar.children)element.disabled=true;key.value=item?.key||'';key.readOnly=!!item&&item.kind==='note';if(item&&item.kind!=='note')key.value='note-'+item.key.slice(0,155);body.value=item?.body||'';key.focus();}
  async function act(element,operation){element.disabled=true;error.textContent='';try{await operation();}catch(reason){error.textContent=reason.message;}finally{element.disabled=false;}}
  function action(text,operation){const element=button(text,()=>act(element,()=>operation(element)));return element;}
  const create=button('새 메모',()=>{const agent=selected();if(agent)edit(null,agent);});toolbar.append(create,button('새로고침',()=>{stopEdit();load();}));
  async function search(){const current=++searchVersion,agent=selected();scope.textContent=agent?.projectRoot||'에이전트 편집에서 프로젝트 폴더를 선택하세요.';list.replaceChildren();create.disabled=!agent;if(!agent){list.append(node('p','detail-path','프로젝트가 지정된 에이전트가 없습니다.'));return;}
    try{const items=await api('workspace.memory.search',{...parameters(agent),query:query.value,limit:10});if(current!==searchVersion)return;
      for(const item of items){const row=node('section','routine-row'),full=node('div');row.append(node('h3','',item.key),node('p','muted',(item.kind==='note'?'메모':item.kind==='accepted'?'이전 완료 기록':'이전 실패 기록')+' · '+new Date(item.updatedAt*1000).toLocaleString('ko-KR')),node('p','detail-path',item.body.slice(0,220)+(item.body.length>220||item.truncated?'…':'')));
        const controls=node('div','detail-actions');controls.append(
          action('전체 보기',async element=>{if(full.childNodes.length){full.replaceChildren();row.querySelector('.detail-path').hidden=false;element.textContent='전체 보기';return;}const value=await api('workspace.memory.read',{...parameters(agent),key:item.key});full.replaceChildren(node('pre','file-text',value.body));row.querySelector('.detail-path').hidden=true;element.textContent='접기';}),
          action(item.kind==='note'?'편집':'메모로 복사',async()=>{const value=await api('workspace.memory.read',{...parameters(agent),key:item.key});edit(value,agent);}),
          action('삭제',async()=>{if(!confirm('프로젝트 메모에서 이 항목을 삭제할까요? 원래 작업 기록은 유지됩니다.'))return;await api('workspace.memory.forget',{...parameters(agent),key:item.key});await search();})
        );row.append(controls,full);list.append(row);
      }
      if(!items.length)list.append(node('p','detail-path','일치하는 프로젝트 메모가 없습니다.'));
    }catch(reason){if(current===searchVersion)error.textContent=reason.message;}
  }
  async function load(){const current=++loadVersion;try{const snapshot=await api('workspace.snapshot');if(current!==loadVersion)return;const previous=agentSelect.value,chat=snapshot.conversations.find(item=>item.id===$('composer').dataset.conversationId);profiles=snapshot.agents.filter(agent=>agent.projectRoot);agentSelect.replaceChildren(...profiles.map(agent=>{const option=node('option','',agent.name+' · '+agent.projectRoot);option.value=agent.id;return option;}));if(profiles.some(agent=>agent.id===previous))agentSelect.value=previous;else if(profiles.some(agent=>agent.id===chat?.resultOwnerId))agentSelect.value=chat.resultOwnerId;agentSelect.disabled=!profiles.length;await search();}catch(reason){error.textContent=reason.message;}}
  agentSelect.onchange=()=>{stopEdit();error.textContent='';search();};query.oninput=()=>{clearTimeout(debounce);debounce=setTimeout(search,180);};
  form.onsubmit=async event=>{event.preventDefault();save.disabled=true;error.textContent='';try{await api('workspace.memory.remember',{...editorScope,key:key.value,body:body.value});stopEdit();await search();}catch(reason){error.textContent=reason.message;}finally{save.disabled=false;}};
  content.append(heading,node('p','field-help','같은 프로젝트의 에이전트가 메모를 공유합니다. 기존 작업 결과도 함께 표시하며, 과거 기록은 현재 상태와 대조해 사용합니다. 검색 결과는 최대 10건입니다.'),agentLabel,scope,toolbar,searchLabel,list,form,error);dialog.append(content);document.body.append(dialog);
  window.room.subscribe(event=>{if(dialog.open&&form.hidden&&event.type==='workspace.memory.changed')search();});
})();
