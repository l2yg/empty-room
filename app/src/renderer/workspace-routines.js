(() => {
  const $=id=>document.getElementById(id),api=(method,params={})=>window.room.request(method,params);
  const node=(tag,className,text)=>{const element=document.createElement(tag);element.className=className||'';if(text!==undefined)element.textContent=text;return element;};
  const button=(text,action)=>{const element=node('button','secondary-button',text);element.type='button';element.onclick=action;return element;};
  const dialog=node('dialog','routine-dialog');dialog.id='routines-dialog';dialog.setAttribute('aria-labelledby','routines-title');
  const content=node('div','dialog-form'),heading=node('div','dialog-heading'),title=node('h2','','루틴 · 예약 작업');title.id='routines-title';
  heading.append(title,button('닫기',()=>dialog.close()));
  const description=node('p','field-help','앱이 켜져 있을 때 실행합니다. 꺼진 동안 놓친 일정은 다시 켤 때 한 번만 처리하고, 담당자가 작업 중이면 해당 예약을 건너뜁니다. 같은 실행의 재시도는 기존 요청 결과를 확인합니다. 재시도도 실패했다면 새 실패 기록에서 다시 시도하세요.');
  const toolbar=node('div','detail-actions'),list=node('div','routine-list'),error=node('p','form-error');error.setAttribute('role','alert');
  const webhooks=window.WorkspaceWebhooksPanel({dialog,refresh:()=>render()});
  const retryOperations=new Map(),retryPending=new Set(),retried=new Set();
  async function retryOperation(routineId,runId){
    const key=JSON.stringify([routineId,runId]);
    if(!retryOperations.has(key)){
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('routine-retry:v1:'+key));
      retryOperations.set(key,Array.from(new Uint8Array(bytes),value=>value.toString(16).padStart(2,'0')).join(''));
    }
    return retryOperations.get(key);
  }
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
  for(const [value,text]of [['once','한 번'],['interval','일정 간격으로 반복'],['weekly','요일과 시각으로 반복'],['monthly','매월 날짜와 시각으로 반복'],['event','문서가 저장될 때'],['webhook','웹훅 이벤트를 받을 때']]){const option=node('option','',text);option.value=value;mode.append(option);}
  const eventDocument=field('event-document','대상 문서','select'),cooldown=field('event-cooldown','최소 실행 간격 · 초'),dailyLimit=field('event-daily-limit','UTC 기준 하루 실행 시도 한도');cooldown.type=dailyLimit.type='number';cooldown.min=60;cooldown.max=86400;dailyLimit.min=1;dailyLimit.max=100;
  const eventHelp=node('p','field-help','앱이 켜져 있는 동안 이후에 저장한 버전만 처리합니다. 중복 버전·최소 간격·일일 한도·작업 중인 담당자는 건너뛰며 자동 재시도하지 않습니다. 한도는 건너뛴 작업 중 시도를 포함하고 UTC 자정에 초기화합니다.');form.append(eventHelp);
  const interval=field('interval','반복 간격 · 분');interval.type='number';interval.min=5;interval.max=525600;interval.value='60';
  const next=field('next','다음 실행');next.type='datetime-local';
  const timezone=node('p','field-help','시간대: '+Intl.DateTimeFormat().resolvedOptions().timeZone+' · 반복은 고정 시간 간격입니다.');form.append(timezone);
  const week=node('fieldset'),dayNames=['월','화','수','목','금','토','일'];week.append(node('legend','','실행 요일'));form.append(week);
  for(const [index,name]of dayNames.entries()){const label=node('label','check-row'),input=node('input');input.type='checkbox';input.value=String(index);label.append(input,document.createTextNode(name+'요일'));week.append(label);}
  const monthDay=field('month-day','매월 실행일','select');for(const value of [...Array.from({length:31},(_,index)=>String(index+1)),'last']){const option=node('option','',value==='last'?'말일':value+'일');option.value=value;monthDay.append(option);}
  const clock=field('clock','실행 시각');clock.type='time';clock.value='09:00';
  const zone=field('zone','시간대 · 예: Asia/Seoul');zone.maxLength=100;
  const exclude=field('exclude-dates','제외 날짜 또는 기간 · YYYY-MM-DD 또는 YYYY-MM-DD..YYYY-MM-DD','textarea');exclude.rows=3;exclude.maxLength=5000;
  const excludeHelp=node('p','field-help','줄바꿈 또는 쉼표로 구분합니다. 기간은 양 끝 날짜를 포함하며 최대 24개, 개별 날짜와 합친 실제 제외일은 최대 366일입니다. 위 시간대의 예약만 건너뛰며 지금 실행은 제외하지 않습니다.');form.append(excludeHelp);
  const holidayCountry=field('holiday-country','공휴일 제외 국가','select'),holidaySubdivision=field('holiday-subdivision','공휴일 지역','select'),holidayObserved=field('holiday-observed','대체공휴일 포함');holidayObserved.type='checkbox';holidayObserved.checked=true;
  let calendarInfo={available:false,countries:{}};
  const holidayHelp=node('p','field-help','선택한 국가·지역의 공휴일을 일정 시간대의 날짜로 제외합니다. 법정 임시공휴일과 최신 변경은 데이터 버전에 따라 다를 수 있습니다.');form.append(holidayHelp);
  function fillHolidayRegions(selected=''){holidaySubdivision.replaceChildren();const all=node('option','','전국');all.value='';holidaySubdivision.append(all);for(const region of calendarInfo.countries[holidayCountry.value]||[]){const option=node('option','',region);option.value=region;holidaySubdivision.append(option);}if(selected&&![...holidaySubdivision.options].some(option=>option.value===selected)){const missing=node('option','',selected+' · 데이터 확인 필요');missing.value=selected;holidaySubdivision.append(missing);}holidaySubdivision.value=selected;}
  function fillHolidayCountries(value){holidayCountry.replaceChildren();const none=node('option','','공휴일 제외 안 함');none.value='';holidayCountry.append(none);for(const country of Object.keys(calendarInfo.countries).sort()){const option=node('option','',country);option.value=country;holidayCountry.append(option);}if(value&&!calendarInfo.countries[value.country]){const missing=node('option','',value.country+' · 데이터 확인 필요');missing.value=value.country;holidayCountry.append(missing);}holidayCountry.value=value?.country||'';holidayObserved.checked=value?.observed!==false;fillHolidayRegions(value?.subdivision||'');}
  function syncHolidays(){const calendar=['weekly','monthly'].includes(mode.value);for(const input of [holidayCountry,holidaySubdivision,holidayObserved])input.parentElement.hidden=!calendar;holidayHelp.hidden=!calendar;holidayCountry.disabled=!calendarInfo.available;holidaySubdivision.disabled=!calendarInfo.available||!holidayCountry.value;holidayObserved.disabled=!calendarInfo.available||!holidayCountry.value;if(!calendarInfo.available)holidayHelp.textContent='공휴일 의존성이 없어 국가 선택을 사용할 수 없습니다. 기존 설정은 유지하며 앱 환경 설치가 필요합니다.';}
  holidayCountry.onchange=()=>{fillHolidayRegions();syncHolidays();};mode.addEventListener('change',syncHolidays);
  const weeklyHelp=node('p','field-help','선택한 시간대의 시각을 따릅니다. 서머타임으로 없는 시각은 건너뛰고, 두 번 나타나는 시각은 처음 한 번만 실행합니다.');form.append(weeklyHelp);
  const enabledLabel=node('label','check-row'),enabled=node('input');enabled.type='checkbox';enabled.id='routine-enabled';enabledLabel.append(enabled,document.createTextNode('자동 실행 켜기'));form.append(enabledLabel);
  for(const key of ['title','conversation','instructions','next'])fields[key].required=true;
  const actions=node('div','dialog-actions'),save=node('button','primary-button','저장');save.type='submit';
  actions.append(button('취소',()=>{form.hidden=true;list.hidden=false;}),save);form.append(actions);
  let routines=[],skills=[],documents=[],snapshot={agents:[],conversations:[]},version=0,editing=null;
  function renderSkills(selected=[],bindings={}){const owner=snapshot.conversations.find(chat=>chat.id===fields.conversation.value)?.resultOwnerId;skillChoices.replaceChildren(node('legend','','사용할 스킬 · 선택 사항, 최대 3개'));for(const skill of skills.filter(skill=>skill.enabledAgentIds.includes(owner)||selected.includes(skill.id))){const label=node('label','check-row'),input=node('input');input.type='checkbox';input.value=skill.id;input.checked=selected.includes(skill.id);label.append(input,document.createTextNode(skill.name+(skill.enabledAgentIds.includes(owner)?'':' · 사용 설정 필요')));skillChoices.append(label);
    if(skill.inputVariables?.length){const values=node('div');const controls=[];for(const variable of skill.inputVariables){const wrapper=node('label','',variable),value=node('input');value.maxLength=1000;value.autocomplete='off';value.dataset.skillId=skill.id;value.dataset.variable=variable;value.value=bindings[skill.id]?.[variable]||'';wrapper.append(value);values.append(wrapper);controls.push(value);}values.append(node('p','field-help','이 값은 루틴과 실행 기록에 저장됩니다. 비밀번호·인증 값은 입력하지 마세요.'));const sync=()=>{values.hidden=!input.checked;for(const value of controls){value.disabled=!input.checked;value.required=input.checked;}};input.onchange=sync;sync();skillChoices.append(values);}
  }if(!skillChoices.querySelector('input'))skillChoices.append(node('p','muted','담당자에게 켜진 스킬이 없습니다. 스킬 라이브러리에서 설정하세요.'));}
  function renderDocuments(selected=''){eventDocument.replaceChildren();const placeholder=node('option','','문서를 선택하세요');placeholder.value='';eventDocument.append(placeholder);for(const doc of documents.filter(item=>item.conversationId===fields.conversation.value)){const option=node('option','',doc.title);option.value=doc.id;eventDocument.append(option);}if(selected&&!documents.some(item=>item.id===selected)){const missing=node('option','','삭제된 문서 · 다른 문서를 선택하세요');missing.value=selected;eventDocument.append(missing);}eventDocument.value=selected;}
  fields.conversation.onchange=()=>{renderSkills();renderDocuments();};
  function syncMode(){const weekly=mode.value==='weekly',monthly=mode.value==='monthly',calendar=weekly||monthly;interval.parentElement.hidden=mode.value!=='interval';interval.required=mode.value==='interval';next.parentElement.hidden=calendar;next.required=!calendar;timezone.hidden=calendar;week.hidden=!weekly;monthDay.parentElement.hidden=!monthly;weeklyHelp.hidden=!calendar;weeklyHelp.textContent=(monthly?'없는 날짜는 건너뜁니다. 말일은 해당 달의 마지막 날입니다. ':'')+'선택한 시간대의 시각을 따릅니다. 서머타임으로 없는 시각은 건너뛰고, 두 번 나타나는 시각은 처음 한 번만 실행합니다.';for(const input of [clock,zone]){input.parentElement.hidden=!calendar;input.required=calendar;}}mode.onchange=syncMode;
  mode.addEventListener('change',()=>{exclude.parentElement.hidden=excludeHelp.hidden=!['weekly','monthly'].includes(mode.value);});
  function syncEvent(){const hook=mode.value==='webhook',event=mode.value==='event'||hook;for(const input of [cooldown,dailyLimit]){input.parentElement.hidden=!event;input.required=event;}eventDocument.parentElement.hidden=mode.value!=='event';eventDocument.required=mode.value==='event';instructions.maxLength=hook?7000:15000;eventHelp.hidden=!event;eventHelp.textContent=hook?'웹훅 작업 지시는 최대 7,000자입니다. 별도로 수신을 시작하고 키를 발급해야 하며 본문은 8,000자까지 받습니다. 중복·최소 간격·UTC 일일 시도 한도를 적용하고 자동 재시도하지 않습니다.':'앱이 켜져 있는 동안 이후에 저장한 버전만 처리합니다. 중복 버전·간격·일일 한도·작업 중인 담당자는 건너뜁니다. 한도는 작업 중 건너뛴 시도를 포함하고 UTC 자정에 초기화합니다.';if(event){next.parentElement.hidden=timezone.hidden=true;next.required=false;}}
  mode.addEventListener('change',syncEvent);
  function schedule(routine){return routine.trigger?(routine.trigger.type==='webhook'?'웹훅 수신':'문서 저장 · '+(documents.find(item=>item.id===routine.trigger.documentId)?.title||'삭제된 문서'))+' · 최소 '+routine.trigger.cooldownSeconds+'초 · UTC 하루 '+routine.trigger.maxDailyRuns+'회':routine.monthly?'매월 '+(routine.monthly.day==='last'?'말일':routine.monthly.day+'일')+' '+routine.monthly.time+' · '+routine.monthly.timeZone:routine.weekly?routine.weekly.weekdays.map(day=>dayNames[day]).join('·')+' '+routine.weekly.time+' · '+routine.weekly.timeZone:routine.intervalSeconds?'매 '+routine.intervalSeconds/60+'분':'한 번';}
  function date(value,timeZone){return new Date(value*1000).toLocaleString('ko-KR',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',...(timeZone?{timeZone,timeZoneName:'short'}:{})});}
  function localDate(value){const time=new Date(value*1000);return new Date(time-time.getTimezoneOffset()*60000).toISOString().slice(0,16);}
  const labels={queued:'전달 대기',accepted:'전달됨',running:'작업 중',completed:'완료',failed:'실패',interrupted:'중단',skipped:'건너뜀',waiting:'확인 대기',dispatching:'전달 중',unconfirmed:'전송 확인 필요'};
  const historyDialog=node('dialog','routine-dialog'),historyContent=node('div','dialog-form'),historyTitle=node('h2','','보존 실행 이력'),historyRows=node('div'),historyError=node('p','form-error'),historyStatus=node('p','field-help'),historyActions=node('div','dialog-actions');
  historyTitle.id='routine-history-title';historyDialog.setAttribute('aria-labelledby',historyTitle.id);historyError.setAttribute('role','alert');historyStatus.setAttribute('role','status');
  let historyTarget=null,historyVersion=0,historyBusy=false,historyPositions=[null],historyIndex=0,historyNext=null;
  const historyBack=button('이전',()=>loadHistory(historyPositions[historyIndex-1],historyIndex-1)),historyForward=button('다음',()=>loadHistory(historyNext,historyIndex+1)),historyRefresh=button('처음부터 새로고침',()=>loadHistory(null,0));
  historyActions.append(historyBack,historyForward,historyRefresh,button('닫기',()=>historyDialog.close()));
  historyContent.append(historyTitle,node('p','field-help','보존된 실행을 50개씩 조회합니다. 종료 이력은 최근 20개만 유지하며, 전달 중이거나 복구에 필요한 기록은 더 오래 남을 수 있습니다. 실패·중단 기록은 현재 설정과 기존 승인 조건으로 명시적으로 다시 시도할 수 있습니다.'),historyStatus,historyError,historyRows,historyActions);historyDialog.append(historyContent);document.body.append(historyDialog);
  function syncHistory(){historyBack.disabled=historyBusy||historyIndex===0;historyForward.disabled=historyBusy||!historyNext;historyRefresh.disabled=historyBusy;}
  async function loadHistory(cursor,index){
    if(historyBusy||!historyTarget||index<0||index>historyIndex&&!cursor)return;
    const target=historyTarget,current=++historyVersion;historyBusy=true;historyError.textContent='';historyStatus.textContent='실행 이력 조회 중…';syncHistory();
    try{
      const result=await api('workspace.routine.history',{id:target.id,cursor});
      if(current!==historyVersion||!historyDialog.open||historyTarget!==target)return;
      const rows=[];
      for(const run of result.items){
        const row=node('section','routine-row');row.append(node('strong','',labels[run.status]||run.status),node('p','field-help',date(run.createdAt)+(run.retryOf?' · 명시적 재시도':'')));
        if(run.error)row.append(node('p','detail-path',run.error));
        if(run.event?.type==='document.saved')row.append(node('p','field-help','문서 저장 버전 '+run.event.revision));
        if(run.event?.type==='webhook')row.append(node('p','field-help','웹훅 이벤트'));
        const timeRetry=!target.trigger&&!run.event,eventRetry=target.enabled&&run.event?.type===target.trigger?.type&&['webhook','document.saved'].includes(run.event?.type)&&(run.event.type!=='document.saved'||run.event.documentId===target.trigger.documentId);
        if(['failed','interrupted'].includes(run.status)&&(timeRetry||eventRetry)){
          const retryNote=node('p','field-help',retried.has(run.id)?'재시도 요청을 만들었습니다. 처음부터 새로고침해 새 실행을 확인하세요.':'');
          const retry=button('이 실행 다시 시도',async()=>{
            if(historyBusy||retryPending.has(run.id)||retried.has(run.id))return;
            const detail=run.event?.type==='document.saved'?'기록된 문서 버전 '+run.event.revision+'을 사용하며 해당 버전이 없으면 거절합니다.':eventRetry?'기록된 외부 이벤트를 다시 사용합니다.':'자동 실행 설정과 다음 예약 시각은 바꾸지 않습니다.';
            if(!confirm('이 실패/중단 기록을 현재 루틴 설정으로 다시 실행할까요? 외부 동작이 중복될 수 있으며 기존 승인 조건을 적용합니다. '+detail))return;
            retryPending.add(run.id);retry.disabled=true;historyError.textContent='';
            const requestVersion=historyVersion;
            try{
              await api('workspace.routine.retry',{id:target.id,runId:run.id,operationId:await retryOperation(target.id,run.id)});retried.add(run.id);
              if(requestVersion===historyVersion&&historyDialog.open&&historyTarget===target)retryNote.textContent='재시도 요청을 만들었습니다. 처음부터 새로고침해 새 실행을 확인하세요.';
            }catch(reason){if(requestVersion===historyVersion&&historyDialog.open&&historyTarget===target)historyError.textContent=reason.message;}
            finally{retryPending.delete(run.id);retry.disabled=retried.has(run.id);}
          });retry.disabled=retryPending.has(run.id)||retried.has(run.id);row.append(retryNote,retry);
        }
        if(run.messageId)row.append(button('대화 열기',()=>{historyDialog.close();dialog.close();window.dispatchEvent(new CustomEvent('workspace:open-conversation',{detail:run.conversationId||target.conversationId}));}));
        rows.push(row);
      }
      if(index===0)historyPositions=[null];else historyPositions[index]=cursor;
      historyIndex=index;historyNext=result.nextCursor;historyRows.replaceChildren(...rows);if(!rows.length)historyRows.append(node('p','field-help','보존된 실행 기록이 없습니다.'));historyStatus.textContent=(index+1)+'페이지 · '+rows.length+'개';
    }catch(reason){if(current===historyVersion&&historyDialog.open){historyError.textContent=reason.message;historyStatus.textContent='이력을 불러오지 못했습니다. 기존 목록은 유지합니다.';}}
    finally{if(current===historyVersion){historyBusy=false;syncHistory();}}
  }
  function showHistory(routine){historyTarget=routine;historyPositions=[null];historyIndex=0;historyNext=null;historyRows.replaceChildren();historyTitle.textContent=routine.title+' · 보존 실행 이력';historyDialog.showModal();loadHistory(null,0);}
  historyDialog.addEventListener('close',()=>{historyVersion++;historyBusy=false;historyTarget=null;historyRows.replaceChildren();historyPositions=[null];historyIndex=0;historyNext=null;});
  async function load(){
    const current=++version;error.textContent='';
    try{const [items,data,library,pages,calendars]=await Promise.all([api('workspace.routine.list'),api('workspace.snapshot'),api('workspace.skill.list'),api('workspace.document.list'),api('workspace.routine.calendars')]);if(current!==version)return;routines=items;snapshot=data;skills=library;documents=pages;calendarInfo=calendars;render();}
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
      top.append(copy,node('span','muted',routine.enabled?'자동 실행 켜짐':'일시정지'));section.append(top);
      section.append(node('p','detail-path',schedule(routine)+' · '+(routine.enabled?(routine.trigger?'다음 이벤트를 기다리는 중':'다음 '+date(routine.nextAt,routine.monthly?.timeZone||routine.weekly?.timeZone)):'자동 실행 안 함')));
      if(routine.trigger?.type==='webhook')section.append(webhooks.card(routine));
      const holiday=routine.weekly?.holidayCalendar||routine.monthly?.holidayCalendar;if(holiday)section.append(node('p','field-help','공휴일 제외 · '+holiday.country+(holiday.subdivision?' / '+holiday.subdivision:'')+(holiday.observed?' · 대체공휴일 포함':'')));
      const exclusions=(routine.weekly||routine.monthly)?.excludeDates;if(exclusions?.length)section.append(node('p','muted','제외 날짜 · '+exclusions.length+'일'));
      const ranges=(routine.weekly||routine.monthly)?.excludeRanges;if(ranges?.length)section.append(node('p','muted','제외 기간 · '+ranges.map(period=>period.start+' ~ '+period.end).join(', ')));
      if(routine.skillIds?.length)section.append(node('p','muted','스킬 · '+routine.skillIds.map(id=>skills.find(skill=>skill.id===id)?.name||'삭제된 스킬').join(', ')));
      const controls=node('div','detail-actions');controls.append(
        action(routine.enabled?'일시정지':'자동 실행 켜기',()=>api('workspace.routine.save',{id:routine.id,enabled:!routine.enabled,expectedUpdatedAt:routine.updatedAt})),
        ...(routine.trigger?.type==='webhook'?[]:[action('지금 실행',()=>api('workspace.routine.run',{id:routine.id,operationId:crypto.randomUUID()}))]),
        button('대화 열기',()=>{dialog.close();window.dispatchEvent(new CustomEvent('workspace:open-conversation',{detail:routine.conversationId}));}),
        button('편집',()=>edit(routine)),
        action('삭제',()=>{if(!confirm('루틴을 삭제할까요? 실행 중인 작업은 대화에서 별도로 중단할 수 있습니다.'))return;return api('workspace.routine.delete',{id:routine.id,expectedUpdatedAt:routine.updatedAt});})
      );section.append(controls);
      const history=node('details','routine-history');history.dataset.routineId=routine.id;history.open=opened.has(routine.id);history.append(node('summary','','최근 실행 · '+routine.history.length));
      for(const run of routine.history){
        const row=node('div','routine-run');row.append(node('time','muted',date(run.createdAt)),node('span','',labels[run.status]||run.status));if(run.retryOf)row.append(node('small','muted','명시적 재시도'));if(run.error)row.append(node('p','detail-path',run.error));
        if(run.event?.type==='document.saved')row.append(node('small','muted','문서 저장 버전 '+run.event.revision));
        const documentChanged=run.event?.type==='document.saved'&&run.event.documentId!==routine.trigger?.documentId;
        if(documentChanged)row.append(node('p','field-help','현재 대상 문서가 달라 이 기록을 다시 실행할 수 없습니다.'));
        if(!routine.trigger&&!run.event&&['failed','interrupted'].includes(run.status)){
          if(retried.has(run.id))row.append(node('p','field-help','재시도 요청을 만들었습니다. 새 실행 이력을 확인하세요.'));
          else{const retry=button('이 예약 다시 시도',async()=>{if(retryPending.has(run.id)||!confirm('이 실패/중단 기록을 현재 루틴 설정으로 한 번 다시 실행할까요? 자동 실행 설정과 다음 예약 시각은 바꾸지 않습니다. 이전 외부 동작이 중복될 수 있으며 기존 승인 조건을 적용합니다.'))return;retryPending.add(run.id);retry.disabled=true;error.textContent='';try{await api('workspace.routine.retry',{id:routine.id,runId:run.id,operationId:await retryOperation(routine.id,run.id)});retried.add(run.id);await load();}catch(reason){error.textContent=reason.message;}finally{retryPending.delete(run.id);retry.disabled=false;}});retry.disabled=retryPending.has(run.id);row.append(retry);}
        }
        if(routine.enabled&&['webhook','document.saved'].includes(routine.trigger?.type)&&run.event?.type===routine.trigger.type&&!documentChanged&&['failed','interrupted'].includes(run.status)){
          if(retried.has(run.id))row.append(node('p','field-help','재시도 요청을 만들었습니다. 새 실행 이력을 확인하세요.'));
          else{const documentRetry=run.event.type==='document.saved',retry=button(documentRetry?'이 문서 버전 다시 시도':'이 이벤트 다시 시도',async()=>{const source=documentRetry?'기록된 문서 저장 버전 '+run.event.revision+'을':'저장된 이벤트를';if(retryPending.has(run.id)||!confirm(source+' 현재 루틴 설정으로 다시 실행할까요? 외부 동작이 중복될 수 있습니다. 최소 간격·일일 한도와 기존 승인 조건을 적용합니다.'+(documentRetry?' 기록된 문서 버전이 없으면 최신 버전으로 대체하지 않고 거절합니다.':'')))return;retryPending.add(run.id);retry.disabled=true;error.textContent='';try{await api('workspace.routine.retry',{id:routine.id,runId:run.id,operationId:await retryOperation(routine.id,run.id)});retried.add(run.id);await load();}catch(reason){error.textContent=reason.message;}finally{retryPending.delete(run.id);retry.disabled=false;}});retry.disabled=retryPending.has(run.id);row.append(retry);}
        }
        history.append(row);
      }
      if(!routine.history.length)history.append(node('p','muted','아직 실행한 기록이 없습니다.'));history.append(button('보존 실행 이력 조회',()=>showHistory(routine)));section.append(history);list.append(section);
    }
    if(!routines.length)list.append(node('p','detail-path','반복해서 맡길 일을 루틴으로 저장하세요. 먼저 지금 실행으로 결과를 확인한 뒤 예약을 켤 수 있습니다.'));
  }
  function edit(routine){
    editing=routine;error.textContent='';fields.title.value=routine?.title||'';instructions.value=routine?.instructions||'';
    fields.conversation.replaceChildren(...snapshot.conversations.filter(chat=>!chat.archived).map(chat=>{const option=node('option','',chat.title);option.value=chat.id;return option;}));
    if(routine)fields.conversation.value=routine.conversationId;fields.conversation.disabled=!!routine;renderSkills(routine?.skillIds||[],routine?.skillInputs||{});
    mode.value=routine?.trigger?(routine.trigger.type==='webhook'?'webhook':'event'):routine?.monthly?'monthly':routine?.weekly?'weekly':routine?.intervalSeconds?'interval':'once';monthDay.value=String(routine?.monthly?.day||1);interval.value=String((routine?.intervalSeconds||3600)/60);next.value=localDate(routine?.nextAt||Date.now()/1000+300);enabled.checked=routine?.enabled||false;
    renderDocuments(routine?.trigger?.documentId||'');cooldown.value=String(routine?.trigger?.cooldownSeconds||300);dailyLimit.value=String(routine?.trigger?.maxDailyRuns||10);
    for(const input of week.querySelectorAll('input'))input.checked=(routine?.weekly?.weekdays||[0,1,2,3,4]).includes(Number(input.value));clock.value=routine?.monthly?.time||routine?.weekly?.time||'09:00';zone.value=routine?.monthly?.timeZone||routine?.weekly?.timeZone||Intl.DateTimeFormat().resolvedOptions().timeZone;syncMode();
    exclude.value=[...(routine?.weekly?.excludeDates||routine?.monthly?.excludeDates||[]),...(routine?.weekly?.excludeRanges||routine?.monthly?.excludeRanges||[]).map(period=>period.start+'..'+period.end)].join('\n');exclude.parentElement.hidden=excludeHelp.hidden=!['weekly','monthly'].includes(mode.value);
    fillHolidayCountries(routine?.weekly?.holidayCalendar||routine?.monthly?.holidayCalendar);syncHolidays();
    syncEvent();
    form.hidden=false;list.hidden=true;fields.title.focus();
  }
  form.onsubmit=async event=>{
    event.preventDefault();save.disabled=true;error.textContent='';
    try{const params={id:editing?.id,title:fields.title.value,conversationId:fields.conversation.value,instructions:instructions.value,enabled:enabled.checked,skillIds:[...skillChoices.querySelectorAll('input:checked')].map(input=>input.value),intervalSeconds:mode.value==='interval'?Number(interval.value)*60:0};
      params.skillInputs=Object.fromEntries(params.skillIds.map(id=>[id,Object.fromEntries([...skillChoices.querySelectorAll('input[data-skill-id]:not(:disabled)')].filter(input=>input.dataset.skillId===id).map(input=>[input.dataset.variable,input.value]))]));
      params.weekly=mode.value==='weekly'?{weekdays:[...week.querySelectorAll('input:checked')].map(input=>Number(input.value)),time:clock.value,timeZone:zone.value.trim()}:null;
      params.monthly=mode.value==='monthly'?{day:monthDay.value==='last'?'last':Number(monthDay.value),time:clock.value,timeZone:zone.value.trim()}:null;
      const dates=[],ranges=[];for(const value of exclude.value.trim().split(/[\s,]+/).filter(Boolean)){if(value.includes('..')){const parts=value.split('..');if(parts.length!==2)throw new Error('제외 기간은 시작일..종료일 형식으로 입력하세요.');ranges.push({start:parts[0],end:parts[1]});}else dates.push(value);}for(const calendar of [params.weekly,params.monthly])if(calendar){if(dates.length)calendar.excludeDates=dates;if(ranges.length)calendar.excludeRanges=ranges;}
      for(const calendar of [params.weekly,params.monthly])if(calendar&&holidayCountry.value)calendar.holidayCalendar={country:holidayCountry.value,subdivision:holidaySubdivision.value||null,observed:holidayObserved.checked};
      params.trigger=['event','webhook'].includes(mode.value)?{type:mode.value==='webhook'?'webhook':'document.saved',...(mode.value==='event'?{documentId:eventDocument.value}:{}),cooldownSeconds:Number(cooldown.value),maxDailyRuns:Number(dailyLimit.value)}:null;
      if(!['weekly','monthly','event','webhook'].includes(mode.value)&&(!editing||next.value!==localDate(editing.nextAt)))params.nextAt=new Date(next.value).getTime()/1000;
      if(editing)params.expectedUpdatedAt=editing.updatedAt;
      await api('workspace.routine.save',params);form.hidden=true;list.hidden=false;await load();
    }catch(reason){error.textContent=reason.message;}finally{save.disabled=false;}
  };
  toolbar.append(button('새 루틴',()=>edit(null)),button('새로고침',load));content.append(heading,description,webhooks.root,toolbar,list,form,error);dialog.append(content);document.body.append(dialog);
  $('routines-open').onclick=()=>{dialog.showModal();form.hidden=true;list.hidden=false;load();webhooks.load().then(()=>render());};
  window.room.subscribe(event=>{
    if(!dialog.open)return;
    if(event.type==='workspace.routine.deleted'||event.type==='workspace.updated'&&(['routine','routine_run'].includes(event.kind)||event.kind==='message'&&event.item.status!=='running'&&routines.some(item=>item.history.some(run=>run.messageId===event.item.id))))load();
  });
})();
