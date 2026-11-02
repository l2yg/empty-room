(() => {
  const $=id=>document.getElementById(id),api=(method,params={})=>window.room.request(method,params);
  function node(tag,className,text){const element=document.createElement(tag);element.className=className||'';if(text!==undefined)element.textContent=text;return element;}
  function button(text,action){const element=node('button','secondary-button',text);element.type='button';element.onclick=action;return element;}
  const launch=button('초안 검토',()=>{dialog.showModal();showList();load();});launch.className='sidebar-link';launch.id='proposals-open';$('skills-open').after(launch);
  const section=node('section'),sectionTitle=node('h3','','저장할 초안'),inline=node('div');section.id='proposal-section';section.append(sectionTitle,inline);$('detail-pane').append(section);
  const dialog=node('dialog','routine-dialog');dialog.id='proposals-dialog';dialog.setAttribute('aria-labelledby','proposals-title');
  const content=node('div','dialog-form'),heading=node('div','dialog-heading'),title=node('h2','','초안 검토');title.id='proposals-title';heading.append(title,button('닫기',()=>dialog.close()));
  const list=node('div','routine-list'),form=node('form','routine-editor'),error=node('p','form-error');error.setAttribute('role','alert');form.hidden=true;
  const views=node('div','detail-actions'),pendingView=button('검토 대기',showList),historyView=button('처리 이력',showHistory),history=node('section'),historyRows=node('div','routine-list'),historyStatus=node('p','field-help'),historyMore=button('다음 50개',()=>loadHistory(true)),historyBack=button('이전 50개',()=>loadHistory(false,true)),historyRefresh=button('처음부터 새로고침',()=>loadHistory(false));history.hidden=true;historyMore.hidden=true;historyStatus.setAttribute('role','status');views.append(pendingView,historyView);const historyNavigation=node('div','dialog-actions');historyNavigation.append(historyBack,historyMore,historyRefresh);history.append(historyStatus,historyRows,historyNavigation);
  const scope=node('p','detail-path'),before=node('details','proposal-before'),beforeTitle=node('summary','','변경 전 내용'),beforeBody=node('pre','file-text');before.append(beforeTitle,beforeBody);before.hidden=true;form.append(scope,before);
  function field(label,tag='input'){const wrapper=node('label','',label),input=node(tag);wrapper.append(input);form.append(wrapper);return input;}
  const name=field('이름'),description=field('설명'),instructions=field('작업 절차 · 검증 · 승인 경계','textarea');name.required=true;instructions.required=true;instructions.rows=7;instructions.maxLength=12000;description.maxLength=500;
  const variables=field('입력 변수 · 한 줄에 영문 이름 하나 · 최대 10개','textarea');variables.rows=3;variables.maxLength=410;
  const evidence=node('details'),evidenceTitle=node('summary','','연결된 원본 시연 자료'),evidenceBody=node('div');evidence.append(evidenceTitle,evidenceBody);evidence.hidden=true;form.append(evidence);let evidenceVersion=0;
  async function loadEvidence(item){
    const current=++evidenceVersion,id=item.payload.demonstrationId;evidence.hidden=!id;evidence.open=false;evidenceBody.replaceChildren();if(!id)return;
    evidenceBody.append(node('p','field-help','원본 시연 자료를 불러오는 중…'));
    try{const source=await api('workspace.skill.demonstration.get',{id});if(current!==evidenceVersion||editing?.id!==item.id)return;
      evidenceBody.replaceChildren(node('p','',source.goal),node('pre','file-text',source.steps.map((step,index)=>(index+1)+'. '+step).join('\n')),node('p','field-help','기대 결과 · '+source.expected));
      for(const material of source.materials||[])evidenceBody.append(button(material.name,async()=>{try{const value=await window.room.attachments('preview',{id:material.id});if(current!==evidenceVersion)return;if(value.image){for(const image of evidenceBody.querySelectorAll('img'))image.remove();const image=node('img','file-image');image.alt=material.name;image.src=value.image;evidenceBody.append(image);}}catch(reason){if(current===evidenceVersion)error.textContent=reason.message;}}));
    }catch(reason){if(current===evidenceVersion)evidenceBody.replaceChildren(node('p','form-error',reason.message));}
  }
  const mode=field('실행 방식','select');for(const [value,text]of [['once','한 번'],['interval','고정 간격으로 반복'],['weekly','요일과 시각으로 반복'],['monthly','매월 날짜와 시각으로 반복'],['event','문서가 저장될 때'],['webhook','웹훅 이벤트를 받을 때']]){const option=node('option','',text);option.value=value;mode.append(option);}
  const eventDocument=field('대상 문서','select'),cooldown=field('최소 실행 간격 · 초'),dailyLimit=field('UTC 기준 하루 실행 시도 한도');eventDocument.id='proposal-event-document';cooldown.id='proposal-event-cooldown';dailyLimit.id='proposal-event-daily-limit';cooldown.type=dailyLimit.type='number';cooldown.min=60;cooldown.max=86400;dailyLimit.min=1;dailyLimit.max=100;
  const eventHelp=node('p','field-help','이후에 저장한 문서 버전만 처리합니다. 중복·간격·일일 한도·담당자 작업 중인 이벤트는 건너뛰며 자동 재시도하지 않습니다. 하루 시도 한도는 UTC 자정에 초기화하고 작업 중 건너뛴 시도도 포함합니다.');form.append(eventHelp);
  const interval=field('반복 간격 · 분');interval.type='number';interval.min=5;interval.max=525600;
  const next=field('다음 실행');next.type='datetime-local';
  const week=node('fieldset'),dayNames=['월','화','수','목','금','토','일'];week.append(node('legend','','실행 요일'));form.append(week);
  for(const [index,day]of dayNames.entries()){const wrapper=node('label','check-row'),input=node('input');input.type='checkbox';input.value=String(index);wrapper.append(input,document.createTextNode(day+'요일'));week.append(wrapper);}
  const monthDay=field('매월 실행일','select');monthDay.id='proposal-month-day';for(const value of [...Array.from({length:31},(_,index)=>String(index+1)),'last']){const option=node('option','',value==='last'?'말일':value+'일');option.value=value;monthDay.append(option);}
  const clock=field('실행 시각');clock.type='time';clock.id='proposal-clock';
  const zone=field('시간대 · 예: Asia/Seoul');zone.maxLength=100;zone.id='proposal-zone';
  const exclude=field('제외 날짜/기간 · YYYY-MM-DD 또는 시작일..종료일','textarea');exclude.id='proposal-exclude-dates';exclude.rows=3;exclude.maxLength=5000;
  const excludeHelp=node('p','field-help','줄바꿈/쉼표로 구분하며 기간은 양 끝 날짜를 포함합니다. 최대 24개 기간, 개별 날짜와 합친 실제 제외일 최대 366일입니다. 선택한 시간대의 예약만 제외하고 지금 실행에는 적용하지 않습니다.');form.append(excludeHelp);
  const enabledLabel=node('label','check-row'),enabled=node('input'),enabledText=document.createTextNode('');enabled.type='checkbox';enabledLabel.append(enabled,enabledText);form.append(enabledLabel);
  const note=node('p','field-help','저장은 초안을 라이브러리에 반영합니다. 사용 설정을 켜지 않으면 자동 실행하지 않습니다.');form.append(note);
  const actions=node('div','dialog-actions'),reject=button('저장하지 않기',()=>resolve(false)),save=node('button','primary-button','저장');save.type='submit';actions.append(button('목록',showList),reject,save);form.append(actions);
  let proposals=[],agents=[],conversations=[],documents=[],editing=null,version=0;
  let historyMode=false,historyItems=[],historyCursor=null,historyBusy=false,historyVersion=0,historyStarts=[null],historyIndex=0;
  function syncHistoryNavigation(){historyMore.hidden=!historyCursor;historyMore.disabled=historyBusy;historyBack.disabled=historyBusy||historyIndex===0;historyRefresh.disabled=historyBusy;}
  function renderHistory(){
    const opened=new Set([...historyRows.querySelectorAll('details[open]')].map(item=>item.dataset.proposalId));
    historyRows.replaceChildren(...historyItems.map(item=>{const row=node('section','routine-row'),outcome=item.status==='accepted'?(item.action==='delete'?'삭제됨':'저장됨'):'저장하지 않음';row.append(node('h3','',label(item)),node('p','field-help',outcome+' · '+new Date((item.resolvedAt||item.createdAt)*1000).toLocaleString('ko-KR')),node('p','detail-path',(agents.find(agent=>agent.id===item.agentId)?.name||'에이전트')+' · '+(conversations.find(chat=>chat.id===item.conversationId)?.title||'대화')));const details=node('details'),payload=item.appliedPayload||item.payload;details.dataset.proposalId=item.id;details.open=opened.has(item.id);details.append(node('summary','',item.appliedPayload?'적용한 설정 보기':'제안 원문 보기'));if(payload.description)details.append(node('p','field-help',payload.description));if(payload.instructions)details.append(node('pre','file-text',payload.instructions));if(payload.inputVariables?.length)details.append(node('p','field-help','입력 변수: '+payload.inputVariables.join(', ')));if(item.kind==='routine')details.append(node('p','field-help',payload.trigger?eventLabel(payload.trigger):payload.weekly?weeklyLabel(payload.weekly):payload.monthly?monthlyLabel(payload.monthly):payload.intervalSeconds?'매 '+payload.intervalSeconds/60+'분':payload.nextAt?new Date(payload.nextAt*1000).toLocaleString('ko-KR'):'한 번 실행'));if(typeof item.enabled==='boolean')details.append(node('p','field-help',(item.kind==='routine'?'자동 실행':'에이전트 사용')+': '+(item.enabled?'켜짐':'꺼짐')));row.append(details);return row;}));
    if(!historyItems.length)historyRows.append(node('p','field-help','처리한 스킬·루틴 초안이 없습니다.'));
    syncHistoryNavigation();
  }
  async function loadHistory(append,back=false){
    if(historyBusy||append&&!historyCursor||back&&historyIndex===0)return;
    const index=back?historyIndex-1:append?historyIndex+1:0,cursor=back?historyStarts[index]:append?historyCursor:null,current=++historyVersion;
    historyBusy=true;syncHistoryNavigation();historyStatus.textContent='처리 이력 불러오는 중…';error.textContent='';
    try{
      const page=await api('workspace.proposal.page',cursor?{cursor}:{});
      if(current!==historyVersion||!dialog.open||!historyMode)return;
      if(!append&&!back)historyStarts=[null];else historyStarts[index]=cursor;
      historyIndex=index;historyItems=page.items;historyCursor=page.nextCursor;renderHistory();historyStatus.textContent=(index+1)+'페이지 · '+historyItems.length+'개 이력'+(historyCursor?'':' · 마지막 이력입니다.');
    }catch(reason){if(current===historyVersion&&dialog.open&&historyMode){error.textContent=reason.message;historyStatus.textContent='불러오지 못했습니다. 표시된 이력과 페이지 위치는 유지합니다.';}}
    finally{if(current===historyVersion){historyBusy=false;syncHistoryNavigation();}}
  }
  function showHistory(){editing=null;evidenceVersion++;form.hidden=list.hidden=true;history.hidden=false;views.hidden=false;historyMode=true;title.textContent='초안 처리 이력';pendingView.setAttribute('aria-pressed','false');historyView.setAttribute('aria-pressed','true');loadHistory(false);}
  function localDate(value){const date=new Date(value*1000);return new Date(date-date.getTimezoneOffset()*60000).toISOString().slice(0,16);}
  function label(item){const payload=item.appliedPayload||item.payload;return (item.kind==='skill'?'스킬 · ':'루틴 · ')+(payload.name||payload.title)+(item.action==='delete'?' · 삭제':item.targetId?' · 수정':'');}
  function card(item){const row=node('section','approval-card');row.append(node('strong','',label(item)),node('p','detail-path',item.payload.instructions.slice(0,180)),button(item.action==='delete'?'삭제 검토':'검토 후 저장',()=>{dialog.showModal();review(item);}));return row;}
  function render(){
    const pending=proposals.filter(item=>item.status==='pending');launch.textContent='초안 검토'+(pending.length?' · '+pending.length:'');
    const current=pending.filter(item=>item.conversationId===$('composer').dataset.conversationId);section.hidden=!current.length;inline.replaceChildren(...current.map(card));
    list.replaceChildren(...pending.map(item=>{const row=node('section','routine-row');row.append(node('h3','',label(item)),node('p','detail-path',(agents.find(agent=>agent.id===item.agentId)?.name||'에이전트')+' · '+(conversations.find(chat=>chat.id===item.conversationId)?.title||'대화')),button('검토',()=>review(item)));return row;}));
    if(!pending.length)list.append(node('p','detail-path','검토할 초안이 없습니다. 대화에서 작업 절차를 스킬로 저장하거나 루틴으로 만들어 달라고 요청할 수 있어요.'));
  }
  function showList(){editing=null;evidenceVersion++;evidenceBody.replaceChildren();evidence.hidden=true;form.hidden=true;list.hidden=false;history.hidden=true;views.hidden=false;historyMode=false;historyVersion++;historyBusy=false;pendingView.setAttribute('aria-pressed','true');historyView.setAttribute('aria-pressed','false');title.textContent='초안 검토';error.textContent='';}
  function syncMode(){const routine=editing?.kind==='routine'&&editing?.action!=='delete',weekly=routine&&mode.value==='weekly',monthly=routine&&mode.value==='monthly',calendar=weekly||monthly,event=routine&&['event','webhook'].includes(mode.value),documentEvent=routine&&mode.value==='event';interval.parentElement.hidden=!routine||mode.value!=='interval';interval.required=routine&&mode.value==='interval';next.parentElement.hidden=!routine||calendar||event;next.required=routine&&!calendar&&!event;week.hidden=!weekly;monthDay.parentElement.hidden=!monthly;for(const input of [clock,zone]){input.parentElement.hidden=!calendar;input.required=calendar;}for(const input of [cooldown,dailyLimit]){input.parentElement.hidden=!event;input.required=event;}eventDocument.parentElement.hidden=!documentEvent;eventDocument.required=documentEvent;instructions.maxLength=mode.value==='webhook'?7000:12000;eventHelp.hidden=!event;eventHelp.textContent=mode.value==='webhook'?'웹훅 작업 지시는 최대 7,000자입니다. 저장 후 루틴 화면에서 별도로 수신을 시작하고 키를 발급해야 합니다. UTC 일일 시도 한도·최소 간격을 적용하며 공개 HTTPS 연결은 제공하지 않습니다.':'이후 저장한 문서 버전을 처리합니다. 중복·간격·UTC 일일 한도·담당자 작업 중인 이벤트는 건너뛰며 자동 재시도하지 않습니다.';}mode.onchange=syncMode;
  function renderDocuments(item){const selected=item.payload.trigger?.documentId||'';eventDocument.replaceChildren();const empty=node('option','','문서를 선택하세요');empty.value='';eventDocument.append(empty);for(const doc of documents.filter(doc=>doc.conversationId===item.conversationId)){const option=node('option','',doc.title);option.value=doc.id;eventDocument.append(option);}if(selected&&!documents.some(doc=>doc.id===selected)){const missing=node('option','','삭제된 문서 · 다시 선택하세요');missing.value=selected;eventDocument.append(missing);}eventDocument.value=selected;cooldown.value=String(item.payload.trigger?.cooldownSeconds||300);dailyLimit.value=String(item.payload.trigger?.maxDailyRuns||10);}
  function eventLabel(trigger){return (trigger.type==='webhook'?'웹훅 수신':'문서 저장: '+(documents.find(doc=>doc.id===trigger.documentId)?.title||'삭제된 문서'))+' · 최소 '+trigger.cooldownSeconds+'초 · UTC 하루 '+trigger.maxDailyRuns+'회 시도';}
  function syncExclusions(){exclude.parentElement.hidden=excludeHelp.hidden=editing?.kind!=='routine'||editing?.action==='delete'||!['weekly','monthly'].includes(mode.value);}mode.addEventListener('change',syncExclusions);
  function rangeLabel(schedule){return schedule.excludeRanges?.length?' · 제외 기간 '+schedule.excludeRanges.map(period=>period.start+' ~ '+period.end).join(', '):'';}
  function weeklyLabel(weekly){return weekly.weekdays.map(day=>dayNames[day]).join('·')+' '+weekly.time+' · '+weekly.timeZone+(weekly.excludeDates?.length?' · 제외 '+weekly.excludeDates.join(', '):'')+rangeLabel(weekly);}
  function monthlyLabel(monthly){return '매월 '+(monthly.day==='last'?'말일':monthly.day+'일')+' '+monthly.time+' · '+monthly.timeZone+(monthly.excludeDates?.length?' · 제외 '+monthly.excludeDates.join(', '):'')+rangeLabel(monthly);}
  function review(item){
    editing=item;error.textContent='';list.hidden=history.hidden=views.hidden=true;historyMode=false;historyVersion++;historyBusy=false;form.hidden=false;title.textContent=(item.kind==='skill'?'스킬':'루틴')+(item.targetId?' 수정 검토':' 초안 검토');
    loadEvidence(item);
    before.hidden=!item.targetId;before.open=false;beforeBody.textContent=item.before?[(item.before.name||item.before.title),item.before.description,item.before.instructions,item.kind==='routine'?(item.before.trigger?eventLabel(item.before.trigger):item.before.monthly?monthlyLabel(item.before.monthly):item.before.weekly?'주간 일정: '+weeklyLabel(item.before.weekly):'다음 실행: '+new Date(item.before.nextAt*1000).toLocaleString()+' · 반복 간격: '+item.before.intervalSeconds+'초'):''].filter(Boolean).join('\n\n'):'';
    enabledLabel.hidden=Boolean(item.targetId&&item.kind==='skill');save.textContent=item.targetId?'변경 적용':'저장';
    name.value=item.payload.name||item.payload.title;name.maxLength=item.kind==='skill'?80:100;description.value=item.payload.description||'';instructions.value=item.payload.instructions;
    description.parentElement.hidden=item.kind!=='skill';
    if(item.before&&item.kind==='skill')beforeBody.textContent+='\n\n기존 입력 변수 · '+((item.before.inputVariables||[]).join(', ')||'없음');
    variables.value=(item.payload.inputVariables||[]).join('\n');variables.parentElement.hidden=item.kind!=='skill'||item.action==='delete';variables.disabled=item.action==='delete';
    for(const input of [mode,interval,next])input.parentElement.hidden=item.kind!=='routine';
    mode.value=item.payload.trigger?(item.payload.trigger.type==='webhook'?'webhook':'event'):item.payload.monthly?'monthly':item.payload.weekly?'weekly':item.payload.intervalSeconds?'interval':'once';monthDay.value=String(item.payload.monthly?.day||1);interval.value=String((item.payload.intervalSeconds||3600)/60);next.value=localDate(item.payload.nextAt||Date.now()/1000+300);next.required=item.kind==='routine';renderDocuments(item);
    for(const input of week.querySelectorAll('input'))input.checked=(item.payload.weekly?.weekdays||[0,1,2,3,4]).includes(Number(input.value));clock.value=item.payload.monthly?.time||item.payload.weekly?.time||'09:00';zone.value=item.payload.monthly?.timeZone||item.payload.weekly?.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone;
    exclude.value=[...(item.payload.weekly?.excludeDates||item.payload.monthly?.excludeDates||[]),...(item.payload.weekly?.excludeRanges||item.payload.monthly?.excludeRanges||[]).map(period=>period.start+'..'+period.end)].join('\n');syncExclusions();
    if(item.kind==='routine')syncMode();enabled.checked=false;enabledText.textContent=item.kind==='skill'?'이 에이전트에서 사용하기':'자동 실행 켜기 · 앱이 켜져 있을 때 실행';
    const conversation=conversations.find(chat=>chat.id===item.conversationId),owner=agents.find(agent=>agent.id===conversation?.resultOwnerId);
    scope.textContent='대화: '+(conversation?.title||'대화')+' · 제안: '+(agents.find(agent=>agent.id===item.agentId)?.name||'에이전트')+(item.kind==='routine'?' · 담당: '+(owner?.name||'에이전트'):'');
    note.textContent=item.kind==='skill'?(item.targetId?'기존 스킬을 수정합니다. 사용 에이전트 설정과 과거 메시지의 스킬 기록은 유지됩니다.':'저장 후 대화에서 스킬을 선택해 사용할 수 있습니다. 사용 설정을 켜면 이 에이전트의 선택 목록에 표시됩니다.'):'자동 실행을 켜면 선택한 일정 또는 이후 문서 저장부터 실행합니다. 꺼두면 일시정지 상태로 저장하며 앱이 켜져 있어야 자동 실행합니다.';
    const deleting=item.action==='delete';
    for(const input of [name,description,instructions,mode,interval,next,clock,zone,eventDocument,cooldown,dailyLimit]){input.disabled=deleting;if(deleting)input.parentElement.hidden=true;}week.disabled=deleting;syncMode();
    name.parentElement.hidden=deleting;instructions.parentElement.hidden=deleting;
    if(deleting){title.textContent=(item.kind==='skill'?'스킬':'루틴')+' 삭제 검토';before.open=true;enabledLabel.hidden=true;save.textContent='삭제';reject.textContent='삭제하지 않기';note.textContent=item.kind==='skill'?'스킬을 삭제하고 연결된 예약을 일시정지합니다. 과거 메시지에 저장된 절차는 유지됩니다.':'루틴과 실행 이력을 삭제합니다. 이미 전송된 대화와 실행 중인 작업은 유지됩니다.';save.focus();}
    else{reject.textContent='저장하지 않기';name.focus();}
    if(item.kind==='routine'&&!deleting)note.textContent+=' 주간·월간 일정은 선택한 시간대의 시각을 따릅니다. 없는 날짜·서머타임 시각은 건너뛰고 중복 시각은 처음 한 번만 실행합니다. 말일은 해당 달의 마지막 날입니다.';
    const holiday=item.payload.weekly?.holidayCalendar||item.payload.monthly?.holidayCalendar;if(item.kind==='routine'&&!deleting&&holiday)note.textContent+=' 공휴일 제외: '+holiday.country+(holiday.subdivision?' / '+holiday.subdivision:'')+(holiday.observed?' · 대체공휴일 포함':' · 대체공휴일 제외')+'. 저장 후 루틴 편집에서 국가·지역을 변경할 수 있습니다.';
  }
  async function resolve(approved){
    if(!editing)return;save.disabled=true;reject.disabled=true;error.textContent='';
    try{const changes=editing.action==='delete'?{}:editing.kind==='skill'?{name:name.value,description:description.value,instructions:instructions.value,inputVariables:variables.value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean)}:{title:name.value,instructions:instructions.value,intervalSeconds:mode.value==='interval'?Number(interval.value)*60:0,weekly:mode.value==='weekly'?{weekdays:[...week.querySelectorAll('input:checked')].map(input=>Number(input.value)),time:clock.value,timeZone:zone.value.trim()}:null};
      if(editing.action!=='delete'&&editing.kind==='routine')changes.monthly=mode.value==='monthly'?{day:monthDay.value==='last'?'last':Number(monthDay.value),time:clock.value,timeZone:zone.value.trim()}:null;
      if(editing.action!=='delete'&&editing.kind==='routine')changes.trigger=['event','webhook'].includes(mode.value)?{type:mode.value==='webhook'?'webhook':'document.saved',...(mode.value==='event'?{documentId:eventDocument.value}:{}),cooldownSeconds:Number(cooldown.value),maxDailyRuns:Number(dailyLimit.value)}:null;
      const dates=[],ranges=[];for(const value of exclude.value.trim().split(/[\s,]+/).filter(Boolean)){if(value.includes('..')){const parts=value.split('..');if(parts.length!==2)throw new Error('제외 기간은 시작일..종료일 형식으로 입력하세요.');ranges.push({start:parts[0],end:parts[1]});}else dates.push(value);}for(const calendar of [changes.weekly,changes.monthly])if(calendar){if(dates.length)calendar.excludeDates=dates;if(ranges.length)calendar.excludeRanges=ranges;}
      for(const calendar of [changes.weekly,changes.monthly])if(calendar){const holidays=editing.payload.weekly?.holidayCalendar||editing.payload.monthly?.holidayCalendar;if(holidays)calendar.holidayCalendar=structuredClone(holidays);}
      if(editing.action!=='delete'&&editing.kind==='routine'&&!['weekly','monthly','event','webhook'].includes(mode.value))changes.nextAt=next.value===localDate(editing.payload.nextAt)?editing.payload.nextAt:new Date(next.value).getTime()/1000;
      await api('workspace.proposal.resolve',{id:editing.id,approved,enabled:enabled.checked,changes});showList();await load();
    }catch(reason){error.textContent=reason.message;}finally{save.disabled=false;reject.disabled=false;}
  }
  form.onsubmit=event=>{event.preventDefault();resolve(true);};
  async function load(openCurrent=false){const current=++version;try{const [items,snapshot,pages]=await Promise.all([api('workspace.proposal.list',{pendingOnly:true}),api('workspace.snapshot'),api('workspace.document.list')]);if(current!==version)return;proposals=items;agents=snapshot.agents;conversations=snapshot.conversations;documents=pages;render();if(openCurrent&&items.some(item=>item.status==='pending'&&item.conversationId===$('composer').dataset.conversationId)&&$('detail-pane').hidden)$('detail-toggle').click();}catch(reason){if(current===version)error.textContent=reason.message;}}
  content.append(heading,views,list,history,form,error);dialog.append(content);document.body.append(dialog);
  dialog.addEventListener('close',()=>{historyVersion++;historyBusy=false;});
  window.addEventListener('workspace:conversation-selected',render);
  window.room.subscribe(event=>{if(event.type==='workspace.updated'&&event.kind==='proposal'){load(event.item.status==='pending');if(dialog.open&&historyMode)historyStatus.textContent='초안 상태가 변경됐습니다. 새 이력은 새로고침으로 확인하세요.';}});
  load(true);
})();
