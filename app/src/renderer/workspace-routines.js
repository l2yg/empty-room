(() => {
  const $=id=>document.getElementById(id),api=(method,params={})=>window.room.request(method,params);
  const node=(tag,className,text)=>{const element=document.createElement(tag);element.className=className||'';if(text!==undefined)element.textContent=text;return element;};
  const button=(text,action)=>{const element=node('button','secondary-button',text);element.type='button';element.onclick=action;return element;};
  const dialog=node('dialog','routine-dialog');dialog.id='routines-dialog';dialog.setAttribute('aria-labelledby','routines-title');
  const content=node('div','dialog-form'),heading=node('div','dialog-heading'),title=node('h2','','루틴 · 예약 작업');title.id='routines-title';
  heading.append(title,button('닫기',()=>dialog.close()));
  const description=node('p','field-help','앱이 켜져 있을 때 실행합니다. 꺼진 동안 놓친 일정은 다시 켤 때 한 번만 처리하고, 담당자가 작업 중이면 해당 예약을 건너뜁니다.');
  const toolbar=node('div','detail-actions'),list=node('div','routine-list'),error=node('p','form-error');error.setAttribute('role','alert');
  const form=node('form','routine-editor');form.hidden=true;
  const fields={};
  function field(key,label,tag='input'){
    const wrapper=node('label','',label),input=node(tag);input.id='routine-'+key;wrapper.append(input);form.append(wrapper);fields[key]=input;return input;
  }
  field('title','이름').maxLength=100;
  field('conversation','결과를 보낼 대화','select');
  const instructions=field('instructions','작업 지시 · 입력 자료, 결과 형식, 승인 조건','textarea');instructions.rows=5;instructions.maxLength=15000;
  const skillChoices=node('fieldset');skillChoices.append(node('legend','','사용할 스킬 · 선택 사항, 최대 3개'));form.append(skillChoices);
  const mode=field('mode','실행 방식','select');
  for(const [value,text]of [['once','한 번'],['interval','일정 간격으로 반복'],['weekly','요일과 시각으로 반복'],['monthly','매월 날짜와 시각으로 반복']]){const option=node('option','',text);option.value=value;mode.append(option);}
  const interval=field('interval','반복 간격 · 분');interval.type='number';interval.min=5;interval.max=525600;interval.value='60';
  const next=field('next','다음 실행');next.type='datetime-local';
  const timezone=node('p','field-help','시간대: '+Intl.DateTimeFormat().resolvedOptions().timeZone+' · 반복은 고정 시간 간격입니다.');form.append(timezone);
  const week=node('fieldset'),dayNames=['월','화','수','목','금','토','일'];week.append(node('legend','','실행 요일'));form.append(week);
  for(const [index,name]of dayNames.entries()){const label=node('label','check-row'),input=node('input');input.type='checkbox';input.value=String(index);label.append(input,document.createTextNode(name+'요일'));week.append(label);}
  const monthDay=field('month-day','매월 실행일','select');for(const value of [...Array.from({length:31},(_,index)=>String(index+1)),'last']){const option=node('option','',value==='last'?'말일':value+'일');option.value=value;monthDay.append(option);}
  const clock=field('clock','실행 시각');clock.type='time';clock.value='09:00';
  const zone=field('zone','시간대 · 예: Asia/Seoul');zone.maxLength=100;
  const exclude=field('exclude-dates','제외 날짜 · YYYY-MM-DD, 줄바꿈 또는 쉼표로 구분','textarea');exclude.rows=3;exclude.maxLength=4400;
  const excludeHelp=node('p','field-help','휴일·휴무일을 최대 366개 지정할 수 있습니다. 위 시간대의 날짜로 예약만 건너뛰며, 지금 실행은 제외하지 않습니다. 국가별 공휴일을 자동으로 추가하지 않습니다.');form.append(excludeHelp);
  const weeklyHelp=node('p','field-help','선택한 시간대의 시각을 따릅니다. 서머타임으로 없는 시각은 건너뛰고, 두 번 나타나는 시각은 처음 한 번만 실행합니다.');form.append(weeklyHelp);
  const enabledLabel=node('label','check-row'),enabled=node('input');enabled.type='checkbox';enabled.id='routine-enabled';enabledLabel.append(enabled,document.createTextNode('예약 실행 켜기'));form.append(enabledLabel);
  for(const key of ['title','conversation','instructions','next'])fields[key].required=true;
  const actions=node('div','dialog-actions'),save=node('button','primary-button','저장');save.type='submit';
  actions.append(button('취소',()=>{form.hidden=true;list.hidden=false;}),save);form.append(actions);
  let routines=[],skills=[],snapshot={agents:[],conversations:[]},version=0,editing=null;
  function renderSkills(selected=[]){const owner=snapshot.conversations.find(chat=>chat.id===fields.conversation.value)?.resultOwnerId;skillChoices.replaceChildren(node('legend','','사용할 스킬 · 선택 사항, 최대 3개'));for(const skill of skills.filter(skill=>skill.enabledAgentIds.includes(owner)||selected.includes(skill.id))){const label=node('label','check-row'),input=node('input');input.type='checkbox';input.value=skill.id;input.checked=selected.includes(skill.id);label.append(input,document.createTextNode(skill.name+(skill.enabledAgentIds.includes(owner)?'':' · 사용 설정 필요')));skillChoices.append(label);}if(!skillChoices.querySelector('input'))skillChoices.append(node('p','muted','담당자에게 켜진 스킬이 없습니다. 스킬 라이브러리에서 설정하세요.'));}
  fields.conversation.onchange=()=>renderSkills();
  function syncMode(){const weekly=mode.value==='weekly',monthly=mode.value==='monthly',calendar=weekly||monthly;interval.parentElement.hidden=mode.value!=='interval';interval.required=mode.value==='interval';next.parentElement.hidden=calendar;next.required=!calendar;timezone.hidden=calendar;week.hidden=!weekly;monthDay.parentElement.hidden=!monthly;weeklyHelp.hidden=!calendar;weeklyHelp.textContent=(monthly?'없는 날짜는 건너뜁니다. 말일은 해당 달의 마지막 날입니다. ':'')+'선택한 시간대의 시각을 따릅니다. 서머타임으로 없는 시각은 건너뛰고, 두 번 나타나는 시각은 처음 한 번만 실행합니다.';for(const input of [clock,zone]){input.parentElement.hidden=!calendar;input.required=calendar;}}mode.onchange=syncMode;
  mode.addEventListener('change',()=>{exclude.parentElement.hidden=excludeHelp.hidden=!['weekly','monthly'].includes(mode.value);});
  function schedule(routine){return routine.monthly?'매월 '+(routine.monthly.day==='last'?'말일':routine.monthly.day+'일')+' '+routine.monthly.time+' · '+routine.monthly.timeZone:routine.weekly?routine.weekly.weekdays.map(day=>dayNames[day]).join('·')+' '+routine.weekly.time+' · '+routine.weekly.timeZone:routine.intervalSeconds?'매 '+routine.intervalSeconds/60+'분':'한 번';}
  function date(value,timeZone){return new Date(value*1000).toLocaleString('ko-KR',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',...(timeZone?{timeZone,timeZoneName:'short'}:{})});}
  function localDate(value){const time=new Date(value*1000);return new Date(time-time.getTimezoneOffset()*60000).toISOString().slice(0,16);}
  const labels={queued:'전달 대기',accepted:'전달됨',running:'작업 중',completed:'완료',failed:'실패',interrupted:'중단',skipped:'건너뜀',waiting:'확인 대기',dispatching:'전달 중'};
  async function load(){
    const current=++version;error.textContent='';
    try{const [items,data,library]=await Promise.all([api('workspace.routine.list'),api('workspace.snapshot'),api('workspace.skill.list')]);if(current!==version)return;routines=items;snapshot=data;skills=library;render();}
    catch(reason){error.textContent=reason.message;}
  }
  async function act(element,operation){element.disabled=true;error.textContent='';try{await operation();await load();}catch(reason){error.textContent=reason.message;}finally{element.disabled=false;}}
  function action(text,operation){const element=button(text,()=>act(element,operation));return element;}
  function render(){
    const opened=new Set([...list.querySelectorAll('details[open]')].map(element=>element.dataset.routineId));
    list.replaceChildren();
    for(const routine of routines){
      const section=node('section','routine-row'),top=node('div','routine-heading'),copy=node('div','row-copy');
      const owner=snapshot.agents.find(agent=>agent.id===routine.agentId),chat=snapshot.conversations.find(chat=>chat.id===routine.conversationId);
      copy.append(node('strong','',routine.title),node('small','',(owner?.name||'에이전트')+' · '+(chat?.title||'대화')));
      top.append(copy,node('span','muted',routine.enabled?'예약 켜짐':'일시정지'));section.append(top);
      section.append(node('p','detail-path',schedule(routine)+' · '+(routine.enabled?'다음 '+date(routine.nextAt,routine.monthly?.timeZone||routine.weekly?.timeZone):'예약 실행 안 함')));
      const exclusions=(routine.weekly||routine.monthly)?.excludeDates;if(exclusions?.length)section.append(node('p','muted','제외 날짜 · '+exclusions.length+'일'));
      if(routine.skillIds?.length)section.append(node('p','muted','스킬 · '+routine.skillIds.map(id=>skills.find(skill=>skill.id===id)?.name||'삭제된 스킬').join(', ')));
      const controls=node('div','detail-actions');controls.append(
        action(routine.enabled?'일시정지':'예약 켜기',()=>api('workspace.routine.save',{id:routine.id,enabled:!routine.enabled})),
        action('지금 실행',()=>api('workspace.routine.run',{id:routine.id,operationId:crypto.randomUUID()})),
        button('대화 열기',()=>{dialog.close();window.dispatchEvent(new CustomEvent('workspace:open-conversation',{detail:routine.conversationId}));}),
        button('편집',()=>edit(routine)),
        action('삭제',()=>{if(!confirm('루틴을 삭제할까요? 실행 중인 작업은 대화에서 별도로 중단할 수 있습니다.'))return;return api('workspace.routine.delete',{id:routine.id});})
      );section.append(controls);
      const history=node('details','routine-history');history.dataset.routineId=routine.id;history.open=opened.has(routine.id);history.append(node('summary','','최근 실행 · '+routine.history.length));
      for(const run of routine.history){const row=node('div','routine-run');row.append(node('time','muted',date(run.createdAt)),node('span','',labels[run.status]||run.status));if(run.error)row.append(node('p','detail-path',run.error));history.append(row);}
      if(!routine.history.length)history.append(node('p','muted','아직 실행한 기록이 없습니다.'));section.append(history);list.append(section);
    }
    if(!routines.length)list.append(node('p','detail-path','반복해서 맡길 일을 루틴으로 저장하세요. 먼저 지금 실행으로 결과를 확인한 뒤 예약을 켤 수 있습니다.'));
  }
  function edit(routine){
    editing=routine;error.textContent='';fields.title.value=routine?.title||'';instructions.value=routine?.instructions||'';
    fields.conversation.replaceChildren(...snapshot.conversations.filter(chat=>!chat.archived).map(chat=>{const option=node('option','',chat.title);option.value=chat.id;return option;}));
    if(routine)fields.conversation.value=routine.conversationId;fields.conversation.disabled=!!routine;renderSkills(routine?.skillIds||[]);
    mode.value=routine?.monthly?'monthly':routine?.weekly?'weekly':routine?.intervalSeconds?'interval':'once';monthDay.value=String(routine?.monthly?.day||1);interval.value=String((routine?.intervalSeconds||3600)/60);next.value=localDate(routine?.nextAt||Date.now()/1000+300);enabled.checked=routine?.enabled||false;
    for(const input of week.querySelectorAll('input'))input.checked=(routine?.weekly?.weekdays||[0,1,2,3,4]).includes(Number(input.value));clock.value=routine?.monthly?.time||routine?.weekly?.time||'09:00';zone.value=routine?.monthly?.timeZone||routine?.weekly?.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone;syncMode();
    exclude.value=(routine?.weekly?.excludeDates||routine?.monthly?.excludeDates||[]).join('\n');exclude.parentElement.hidden=excludeHelp.hidden=!['weekly','monthly'].includes(mode.value);
    form.hidden=false;list.hidden=true;fields.title.focus();
  }
  form.onsubmit=async event=>{
    event.preventDefault();save.disabled=true;error.textContent='';
    try{const params={id:editing?.id,title:fields.title.value,conversationId:fields.conversation.value,instructions:instructions.value,enabled:enabled.checked,skillIds:[...skillChoices.querySelectorAll('input:checked')].map(input=>input.value),intervalSeconds:mode.value==='interval'?Number(interval.value)*60:0};
      params.weekly=mode.value==='weekly'?{weekdays:[...week.querySelectorAll('input:checked')].map(input=>Number(input.value)),time:clock.value,timeZone:zone.value.trim()}:null;
      params.monthly=mode.value==='monthly'?{day:monthDay.value==='last'?'last':Number(monthDay.value),time:clock.value,timeZone:zone.value.trim()}:null;
      const dates=exclude.value.trim()?exclude.value.trim().split(/[\s,]+/):[];for(const calendar of [params.weekly,params.monthly])if(calendar&&dates.length)calendar.excludeDates=dates;
      if(!['weekly','monthly'].includes(mode.value)&&(!editing||next.value!==localDate(editing.nextAt)))params.nextAt=new Date(next.value).getTime()/1000;
      await api('workspace.routine.save',params);form.hidden=true;list.hidden=false;await load();
    }catch(reason){error.textContent=reason.message;}finally{save.disabled=false;}
  };
  toolbar.append(button('새 루틴',()=>edit(null)),button('새로고침',load));content.append(heading,description,toolbar,list,form,error);dialog.append(content);document.body.append(dialog);
  $('routines-open').onclick=()=>{dialog.showModal();form.hidden=true;list.hidden=false;load();};
  window.room.subscribe(event=>{
    if(!dialog.open)return;
    if(event.type==='workspace.routine.deleted'||event.type==='workspace.updated'&&(['routine','routine_run'].includes(event.kind)||event.kind==='message'&&event.item.status!=='running'&&routines.some(item=>item.history.some(run=>run.messageId===event.item.id))))load();
  });
})();
