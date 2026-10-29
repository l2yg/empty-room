(() => {
  window.WorkspaceWebhooksPanel=({dialog,refresh})=>{
    const api=(action,params={})=>window.room.request('workspace.webhook.'+action,params);
    const node=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;};
    const button=(text,handler)=>{const el=node('button','secondary-button',text);el.type='button';el.onclick=handler;return el;};
    const root=node('fieldset'),legend=node('legend','','로컬 웹훅 수신'),portLabel=node('label','','수신 포트'),port=node('input'),status=node('p','field-help'),error=node('p','form-error');port.type='number';port.min=1024;port.max=65535;port.value='44991';port.id='webhook-port';portLabel.append(port);status.setAttribute('role','status');error.setAttribute('role','alert');
    try{const saved=Number(localStorage.getItem('empty-room-webhook-port'));if(Number.isSafeInteger(saved)&&saved>=1024&&saved<=65535)port.value=String(saved);}catch{}
    let state={running:false,port:null},busy=false;const keys=new Map();
    const start=button('수신 시작',()=>change('start')),stop=button('수신 중지',()=>change('stop')),actions=node('div','detail-actions');actions.append(start,stop);
    root.append(legend,node('p','field-help','기본은 꺼짐입니다. 이 PC의 127.0.0.1에서만 수신하며 외부 서비스에는 별도의 HTTPS 릴레이가 필요합니다. 중지해도 이미 전달한 작업은 대화에서 별도로 중단해야 합니다.'),portLabel,actions,status,error);
    function sync(){port.disabled=busy||state.running;start.disabled=busy||state.running;stop.disabled=busy||!state.running;status.textContent=busy?'수신 상태 변경 중…':state.running?'수신 중 · http://127.0.0.1:'+state.port:'수신 꺼짐';}
    async function change(action){busy=true;error.textContent='';sync();try{state=await api(action,action==='start'?{port:Number(port.value)}:{});if(state.running){port.value=String(state.port);try{localStorage.setItem('empty-room-webhook-port',port.value);}catch{}}refresh();}catch(reason){error.textContent=reason.message;}finally{busy=false;sync();}}
    async function load(){try{state=await api('status');if(state.running)port.value=String(state.port);sync();}catch(reason){error.textContent=reason.message;}}
    function card(routine){
      const section=node('section','routine-webhook'),hint=node('p','field-help','인증 키는 발급 직후에만 표시됩니다. 다른 곳에 연결할 때는 Authorization: Bearer 헤더에 넣으세요.'),controls=node('div','detail-actions');
      const endpoint=state.running?'http://127.0.0.1:'+state.port+'/events/'+routine.id:'';
      section.append(node('p','detail-path',endpoint||'수신을 시작하면 이 루틴의 로컬 주소가 표시됩니다.'));
      const copyUrl=button('주소 복사',async()=>{try{await navigator.clipboard.writeText(endpoint);copyUrl.textContent='복사됨';}catch{error.textContent='주소를 복사하지 못했습니다.';}});copyUrl.disabled=!endpoint;
      const rotate=button('인증 키 발급/교체',async()=>{if(!confirm('새 키를 발급하면 기존 키는 즉시 사용할 수 없습니다. 계속할까요?'))return;rotate.disabled=true;error.textContent='';try{const result=await api('rotate',{id:routine.id});if(dialog.open){keys.set(routine.id,result.token);refresh();}}catch(reason){error.textContent=reason.message;}finally{rotate.disabled=false;}});
      controls.append(copyUrl,rotate);section.append(hint,controls);
      const receipts=node('details','routine-history'),receiptList=node('div'),receiptStatus=node('p','field-help');receipts.append(node('summary','','최근 수신 기록'),node('p','field-help','최근 50건입니다. 이벤트 본문·인증 키는 표시하지 않습니다. 수신 상태와 실제 작업 상태를 구분하며, 실행 이력이 보관 한도를 넘으면 작업 상태는 미확인입니다.'),receiptStatus,receiptList);
      const labels={received:'수신 후 전달 여부 미확인',queued:'전달 대기',accepted:'전달됨',dispatching:'전달 중',running:'작업 중',completed:'완료',failed:'실패',interrupted:'중단',waiting:'확인 대기',skipped:'건너뜀'};let loading=false,loaded=false;
      async function loadReceipts(){if(loading)return;loading=true;receiptStatus.textContent='수신 기록을 불러오는 중…';try{const items=await api('receipts',{id:routine.id});if(!section.isConnected||!dialog.open)return;receiptList.replaceChildren();for(const item of items){const row=node('div','routine-run');row.append(node('time','muted',new Date(item.createdAt*1000).toLocaleString('ko-KR')),node('span','','수신: '+(labels[item.receiptStatus]||'미확인')),node('span','','작업: '+(labels[item.executionStatus]||'미확인')),node('small','muted','이벤트 '+item.eventKey+' · 중복 억제 '+item.duplicateCount+'회'));receiptList.append(row);}receiptStatus.textContent=items.length?items.length+'건 · 재처리는 실행 이력에서 확인하세요.':'수신 기록이 없습니다.';loaded=true;}catch(reason){receiptStatus.textContent=reason.message;}finally{loading=false;}}
      receipts.append(button('수신 기록 새로고침',loadReceipts));receipts.addEventListener('toggle',()=>{if(receipts.open&&!loaded)loadReceipts();});section.append(receipts);
      if(keys.has(routine.id)){
        const input=node('input'),label=node('label','','인증 키 · 창을 닫으면 다시 표시하지 않습니다.');input.type='password';input.readOnly=true;input.value=keys.get(routine.id);input.autocomplete='off';input.dataset.webhookSecret='true';label.append(input);
        const reveal=button('키 표시',()=>{input.type=input.type==='password'?'text':'password';reveal.textContent=input.type==='password'?'키 표시':'키 숨기기';}),copy=button('키 복사',async()=>{try{await navigator.clipboard.writeText(keys.get(routine.id));copy.textContent='복사됨';}catch{error.textContent='키를 복사하지 못했습니다.';}}),keyActions=node('div','detail-actions');keyActions.append(reveal,copy);section.append(label,keyActions);
      }
      section.append(node('pre','file-text','POST /events/'+routine.id+'\nContent-Type: application/json\nAuthorization: Bearer 발급받은_키\n\n{"eventId":"서비스의-고유-이벤트-ID","text":"처리할 이벤트 본문"}'));return section;
    }
    dialog.addEventListener('close',()=>{keys.clear();for(const input of dialog.querySelectorAll('[data-webhook-secret]'))input.value='';});
    window.room.subscribe(event=>{if(event.type==='workspace.webhook.status'){state={running:event.running,port:event.port};sync();if(dialog.open)refresh();}});
    sync();return {root,load,card};
  };
})();
