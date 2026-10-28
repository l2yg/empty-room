(() => {
  const $=id=>document.getElementById(id),api=(method,params={})=>window.room.request(method,params);
  function node(tag,className,text){const element=document.createElement(tag);element.className=className||'';if(text!==undefined)element.textContent=text;return element;}
  function button(text,action){const element=node('button','secondary-button',text);element.type='button';element.onclick=action;return element;}
  const launch=button('초안 검토',()=>{dialog.showModal();showList();load();});launch.className='sidebar-link';launch.id='proposals-open';$('skills-open').after(launch);
  const section=node('section'),sectionTitle=node('h3','','저장할 초안'),inline=node('div');section.id='proposal-section';section.append(sectionTitle,inline);$('detail-pane').append(section);
  const dialog=node('dialog','routine-dialog');dialog.id='proposals-dialog';dialog.setAttribute('aria-labelledby','proposals-title');
  const content=node('div','dialog-form'),heading=node('div','dialog-heading'),title=node('h2','','초안 검토');title.id='proposals-title';heading.append(title,button('닫기',()=>dialog.close()));
  const list=node('div','routine-list'),form=node('form','routine-editor'),error=node('p','form-error');error.setAttribute('role','alert');form.hidden=true;
  const scope=node('p','detail-path'),before=node('details','proposal-before'),beforeTitle=node('summary','','변경 전 내용'),beforeBody=node('pre','file-text');before.append(beforeTitle,beforeBody);before.hidden=true;form.append(scope,before);
  function field(label,tag='input'){const wrapper=node('label','',label),input=node(tag);wrapper.append(input);form.append(wrapper);return input;}
  const name=field('이름'),description=field('설명'),instructions=field('작업 절차 · 검증 · 승인 경계','textarea');name.required=true;instructions.required=true;instructions.rows=7;instructions.maxLength=12000;description.maxLength=500;
  const mode=field('예약 방식','select');for(const [value,text]of [['once','한 번'],['interval','고정 간격으로 반복'],['weekly','요일과 시각으로 반복'],['monthly','매월 날짜와 시각으로 반복']]){const option=node('option','',text);option.value=value;mode.append(option);}
  const interval=field('반복 간격 · 분');interval.type='number';interval.min=5;interval.max=525600;
  const next=field('다음 실행');next.type='datetime-local';
  const week=node('fieldset'),dayNames=['월','화','수','목','금','토','일'];week.append(node('legend','','실행 요일'));form.append(week);
  for(const [index,day]of dayNames.entries()){const wrapper=node('label','check-row'),input=node('input');input.type='checkbox';input.value=String(index);wrapper.append(input,document.createTextNode(day+'요일'));week.append(wrapper);}
  const monthDay=field('매월 실행일','select');monthDay.id='proposal-month-day';for(const value of [...Array.from({length:31},(_,index)=>String(index+1)),'last']){const option=node('option','',value==='last'?'말일':value+'일');option.value=value;monthDay.append(option);}
  const clock=field('실행 시각');clock.type='time';clock.id='proposal-clock';
  const zone=field('시간대 · 예: Asia/Seoul');zone.maxLength=100;zone.id='proposal-zone';
  const exclude=field('제외 날짜 · YYYY-MM-DD, 줄바꿈 또는 쉼표로 구분','textarea');exclude.id='proposal-exclude-dates';exclude.rows=3;exclude.maxLength=4400;
  const excludeHelp=node('p','field-help','선택한 시간대의 예약 실행에서 제외합니다. 최대 366일이며 지금 실행에는 적용하지 않습니다. 공휴일을 자동으로 추가하지 않습니다.');form.append(excludeHelp);
  const enabledLabel=node('label','check-row'),enabled=node('input'),enabledText=document.createTextNode('');enabled.type='checkbox';enabledLabel.append(enabled,enabledText);form.append(enabledLabel);
  const note=node('p','field-help','저장은 초안을 라이브러리에 반영합니다. 사용 설정을 켜지 않으면 자동 실행하지 않습니다.');form.append(note);
  const actions=node('div','dialog-actions'),reject=button('저장하지 않기',()=>resolve(false)),save=node('button','primary-button','저장');save.type='submit';actions.append(button('목록',showList),reject,save);form.append(actions);
  let proposals=[],agents=[],conversations=[],editing=null,version=0;
  function localDate(value){const date=new Date(value*1000);return new Date(date-date.getTimezoneOffset()*60000).toISOString().slice(0,16);}
  function label(item){return (item.kind==='skill'?'스킬 · ':'루틴 · ')+(item.payload.name||item.payload.title)+(item.action==='delete'?' · 삭제':item.targetId?' · 수정':'');}
  function card(item){const row=node('section','approval-card');row.append(node('strong','',label(item)),node('p','detail-path',item.payload.instructions.slice(0,180)),button(item.action==='delete'?'삭제 검토':'검토 후 저장',()=>{dialog.showModal();review(item);}));return row;}
  function render(){
    const pending=proposals.filter(item=>item.status==='pending');launch.textContent='초안 검토'+(pending.length?' · '+pending.length:'');
    const current=pending.filter(item=>item.conversationId===$('composer').dataset.conversationId);section.hidden=!current.length;inline.replaceChildren(...current.map(card));
    list.replaceChildren(...pending.map(item=>{const row=node('section','routine-row');row.append(node('h3','',label(item)),node('p','detail-path',(agents.find(agent=>agent.id===item.agentId)?.name||'에이전트')+' · '+(conversations.find(chat=>chat.id===item.conversationId)?.title||'대화')),button('검토',()=>review(item)));return row;}));
    if(!pending.length)list.append(node('p','detail-path','검토할 초안이 없습니다. 대화에서 작업 절차를 스킬로 저장하거나 루틴으로 만들어 달라고 요청할 수 있어요.'));
  }
  function showList(){editing=null;form.hidden=true;list.hidden=false;title.textContent='초안 검토';error.textContent='';}
  function syncMode(){const routine=editing?.kind==='routine'&&editing?.action!=='delete',weekly=routine&&mode.value==='weekly',monthly=routine&&mode.value==='monthly',calendar=weekly||monthly;interval.parentElement.hidden=!routine||mode.value!=='interval';interval.required=routine&&mode.value==='interval';next.parentElement.hidden=!routine||calendar;next.required=routine&&!calendar;week.hidden=!weekly;monthDay.parentElement.hidden=!monthly;for(const input of [clock,zone]){input.parentElement.hidden=!calendar;input.required=calendar;}}mode.onchange=syncMode;
  function syncExclusions(){exclude.parentElement.hidden=excludeHelp.hidden=editing?.kind!=='routine'||editing?.action==='delete'||!['weekly','monthly'].includes(mode.value);}mode.addEventListener('change',syncExclusions);
  function weeklyLabel(weekly){return weekly.weekdays.map(day=>dayNames[day]).join('·')+' '+weekly.time+' · '+weekly.timeZone+(weekly.excludeDates?.length?' · 제외 '+weekly.excludeDates.join(', '):'');}
  function monthlyLabel(monthly){return '매월 '+(monthly.day==='last'?'말일':monthly.day+'일')+' '+monthly.time+' · '+monthly.timeZone+(monthly.excludeDates?.length?' · 제외 '+monthly.excludeDates.join(', '):'');}
  function review(item){
    editing=item;error.textContent='';list.hidden=true;form.hidden=false;title.textContent=(item.kind==='skill'?'스킬':'루틴')+(item.targetId?' 수정 검토':' 초안 검토');
    before.hidden=!item.targetId;before.open=false;beforeBody.textContent=item.before?[(item.before.name||item.before.title),item.before.description,item.before.instructions,item.kind==='routine'?(item.before.monthly?monthlyLabel(item.before.monthly):item.before.weekly?'주간 일정: '+weeklyLabel(item.before.weekly):'다음 실행: '+new Date(item.before.nextAt*1000).toLocaleString()+' · 반복 간격: '+item.before.intervalSeconds+'초'):''].filter(Boolean).join('\n\n'):'';
    enabledLabel.hidden=Boolean(item.targetId&&item.kind==='skill');save.textContent=item.targetId?'변경 적용':'저장';
    name.value=item.payload.name||item.payload.title;name.maxLength=item.kind==='skill'?80:100;description.value=item.payload.description||'';instructions.value=item.payload.instructions;
    description.parentElement.hidden=item.kind!=='skill';
    for(const input of [mode,interval,next])input.parentElement.hidden=item.kind!=='routine';
    mode.value=item.payload.monthly?'monthly':item.payload.weekly?'weekly':item.payload.intervalSeconds?'interval':'once';monthDay.value=String(item.payload.monthly?.day||1);interval.value=String((item.payload.intervalSeconds||3600)/60);next.value=localDate(item.payload.nextAt||Date.now()/1000+300);next.required=item.kind==='routine';
    for(const input of week.querySelectorAll('input'))input.checked=(item.payload.weekly?.weekdays||[0,1,2,3,4]).includes(Number(input.value));clock.value=item.payload.monthly?.time||item.payload.weekly?.time||'09:00';zone.value=item.payload.monthly?.timeZone||item.payload.weekly?.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone;
    exclude.value=(item.payload.weekly?.excludeDates||item.payload.monthly?.excludeDates||[]).join('\n');syncExclusions();
    if(item.kind==='routine')syncMode();enabled.checked=false;enabledText.textContent=item.kind==='skill'?'이 에이전트에서 사용하기':'예약 실행 켜기 · 앱이 켜져 있을 때 실행';
    const conversation=conversations.find(chat=>chat.id===item.conversationId),owner=agents.find(agent=>agent.id===conversation?.resultOwnerId);
    scope.textContent='대화: '+(conversation?.title||'대화')+' · 제안: '+(agents.find(agent=>agent.id===item.agentId)?.name||'에이전트')+(item.kind==='routine'?' · 담당: '+(owner?.name||'에이전트')+' · 시간대: '+Intl.DateTimeFormat().resolvedOptions().timeZone:'');
    note.textContent=item.kind==='skill'?(item.targetId?'기존 스킬을 수정합니다. 사용 에이전트 설정과 과거 메시지의 스킬 기록은 유지됩니다.':'저장 후 대화에서 스킬을 선택해 사용할 수 있습니다. 사용 설정을 켜면 이 에이전트의 선택 목록에 표시됩니다.'):'예약 실행을 켜면 지정한 시각부터 실행합니다. 꺼두면 일시정지 상태로 저장합니다. 앱이 켜져 있어야 예약이 실행됩니다.';
    const deleting=item.action==='delete';
    for(const input of [name,description,instructions,mode,interval,next,clock,zone]){input.disabled=deleting;if(deleting)input.parentElement.hidden=true;}week.disabled=deleting;syncMode();
    name.parentElement.hidden=deleting;instructions.parentElement.hidden=deleting;
    if(deleting){title.textContent=(item.kind==='skill'?'스킬':'루틴')+' 삭제 검토';before.open=true;enabledLabel.hidden=true;save.textContent='삭제';reject.textContent='삭제하지 않기';note.textContent=item.kind==='skill'?'스킬을 삭제하고 연결된 예약을 일시정지합니다. 과거 메시지에 저장된 절차는 유지됩니다.':'루틴과 실행 이력을 삭제합니다. 이미 전송된 대화와 실행 중인 작업은 유지됩니다.';save.focus();}
    else{reject.textContent='저장하지 않기';name.focus();}
    if(item.kind==='routine'&&!deleting)note.textContent+=' 주간·월간 일정은 선택한 시간대의 시각을 따릅니다. 없는 날짜·서머타임 시각은 건너뛰고 중복 시각은 처음 한 번만 실행합니다. 말일은 해당 달의 마지막 날입니다.';
  }
  async function resolve(approved){
    if(!editing)return;save.disabled=true;reject.disabled=true;error.textContent='';
    try{const changes=editing.action==='delete'?{}:editing.kind==='skill'?{name:name.value,description:description.value,instructions:instructions.value}:{title:name.value,instructions:instructions.value,intervalSeconds:mode.value==='interval'?Number(interval.value)*60:0,weekly:mode.value==='weekly'?{weekdays:[...week.querySelectorAll('input:checked')].map(input=>Number(input.value)),time:clock.value,timeZone:zone.value.trim()}:null};
      if(editing.action!=='delete'&&editing.kind==='routine')changes.monthly=mode.value==='monthly'?{day:monthDay.value==='last'?'last':Number(monthDay.value),time:clock.value,timeZone:zone.value.trim()}:null;
      const dates=exclude.value.trim()?exclude.value.trim().split(/[\s,]+/):[];for(const calendar of [changes.weekly,changes.monthly])if(calendar&&dates.length)calendar.excludeDates=dates;
      if(editing.action!=='delete'&&editing.kind==='routine'&&!['weekly','monthly'].includes(mode.value))changes.nextAt=next.value===localDate(editing.payload.nextAt)?editing.payload.nextAt:new Date(next.value).getTime()/1000;
      await api('workspace.proposal.resolve',{id:editing.id,approved,enabled:enabled.checked,changes});showList();await load();
    }catch(reason){error.textContent=reason.message;}finally{save.disabled=false;reject.disabled=false;}
  }
  form.onsubmit=event=>{event.preventDefault();resolve(true);};
  async function load(openCurrent=false){const current=++version;try{const [items,snapshot]=await Promise.all([api('workspace.proposal.list'),api('workspace.snapshot')]);if(current!==version)return;proposals=items;agents=snapshot.agents;conversations=snapshot.conversations;render();if(openCurrent&&items.some(item=>item.status==='pending'&&item.conversationId===$('composer').dataset.conversationId)&&$('detail-pane').hidden)$('detail-toggle').click();}catch(reason){error.textContent=reason.message;}}
  content.append(heading,list,form,error);dialog.append(content);document.body.append(dialog);
  window.addEventListener('workspace:conversation-selected',render);
  window.room.subscribe(event=>{if(event.type==='workspace.updated'&&event.kind==='proposal')load(event.item.status==='pending');});
  load(true);
})();
