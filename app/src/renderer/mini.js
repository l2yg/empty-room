const $=id=>document.getElementById(id);
const labels={planning:'계획 중',pending:'대기',starting:'준비 중',running:'작업 중',waiting:'응답 대기',completed:'완료',failed:'실패',stopped:'중단',blocked:'차단'};
const finished=new Set(['completed','failed','stopped','blocked']);
let snapshot=null,pressed=false,dragReady=null,dragged=false,origin=null,stopRunId=null;
let desiredExpanded=false,revealFrame=null;
let appearance=null,highlightTimer=null;

function error(value) { $('error').hidden=!value;$('error').textContent=value||'';$('pebble').title=value||'클릭하여 작업실 열기 · 드래그하여 이동'; }
async function action(name,params={}) { try { return await window.mini.action(name,params); } catch(value) { error(value.message||String(value)); } }
function render(state) {
  snapshot=state;
  if(appearance!==state.appearance){
    appearance=state.appearance;clearTimeout(highlightTimer);
    $('pebble').classList.remove('is-appearing');
    requestAnimationFrame(()=>{
      $('pebble').classList.add('is-appearing');
      highlightTimer=setTimeout(()=>$('pebble').classList.remove('is-appearing'),1100);
    });
  }
  if (state.expanded!==desiredExpanded) {
    desiredExpanded=state.expanded;
    if(revealFrame!==null)cancelAnimationFrame(revealFrame);
    if(state.expanded) {
      document.body.dataset.expanded='false';
      revealFrame=requestAnimationFrame(()=>{
        revealFrame=requestAnimationFrame(()=>{revealFrame=null;if(desiredExpanded)document.body.dataset.expanded='true';});
      });
    } else {revealFrame=null;document.body.dataset.expanded='false';}
  }
  document.body.dataset.side=state.side;document.body.dataset.vertical=state.vertical;
  document.body.dataset.running=String(!!state.run&&!finished.has(state.run.status));
  document.body.dataset.attention=String(state.active>0&&!state.workbenchDetails);
  $('panel').inert=!state.expanded;
  $('pebble').setAttribute('aria-expanded',String(state.workbenchOpen));
  $('pebble').setAttribute('aria-label',state.workbenchOpen?'미니 작업실 접기. 드래그하여 이동':'미니 작업실 열기. 드래그하여 이동');
  $('notice').hidden=!state.run?.approvals;$('notice').textContent=String(state.run?.approvals||'');
  $('status').textContent=state.error?'연결 확인 필요':state.run?(labels[state.run.status]||state.run.status):'작업실 대기 중';
  $('title').textContent=state.run?.title||'함께할 작업을 기다리고 있어요';
  $('title').title=state.run?.title||'';
  $('activity-note').textContent=state.run?.approvals?`확인이 필요한 요청 ${state.run.approvals}개 · 전체 앱에서 응답해주세요.`:state.active>1?`총 ${state.active}개 작업 진행 중 · 가장 최근 작업입니다.`:state.run?'현재 작업의 진행 상황입니다.':'전체 앱에서 새 작업을 시작하세요.';
  $('workers').replaceChildren();
  for(const worker of state.run?.workers||[]) {
    const row=document.createElement('div');row.className='worker';row.dataset.status=worker.status;
    const dot=document.createElement('span');dot.className='worker-dot';
    const role=document.createElement('strong');role.textContent=worker.role;
    const status=document.createElement('small');status.textContent=labels[worker.status]||worker.status;
    row.append(dot,role,status);$('workers').append(row);
  }
  if(!$('workers').children.length) { const empty=document.createElement('p');empty.className='empty';empty.textContent='아직 배정된 워커가 없어요.';$('workers').append(empty); }
  $('activity').replaceChildren();
  for(const item of state.run?.activity||[]) {
    const line=document.createElement('p');line.className='activity-item';line.textContent=item.source+' · '+item.body;$('activity').append(line);
  }
  if(!$('activity').children.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='새로운 활동이 여기에 표시됩니다.';$('activity').append(empty);}
  $('stop').hidden=!state.run||finished.has(state.run.status);
  if($('stop').hidden||!state.expanded||stopRunId!==state.run?.id)$('stop-confirm').hidden=true;
  error(state.error);
}

$('pebble').addEventListener('pointerdown',event=>{
  if(event.button!==0)return;
  if(pressed&&dragged)return;
  pressed=true;dragged=false;origin={x:event.screenX,y:event.screenY};
  $('pebble').setPointerCapture(event.pointerId);
  dragReady=null;
});
$('pebble').addEventListener('pointermove',event=>{
  if(!pressed)return;
  if(!dragged&&Math.hypot(event.screenX-origin.x,event.screenY-origin.y)>5){
    dragged=true;dragReady=window.mini.action('drag-start');dragReady.catch(value=>error(value.message));
  }
  $('pebble').classList.toggle('is-dragging',dragged);
});
async function release(event) {
  if(!pressed)return;
  pressed=false;
  if($('pebble').hasPointerCapture(event.pointerId))$('pebble').releasePointerCapture(event.pointerId);
  $('pebble').classList.remove('is-dragging');
  try {
    if(dragged){await dragReady;await window.mini.action('drag-end',{cancelled:event.type!=='pointerup',reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches});}
    else if(event.type==='pointerup')await action('toggle');
  }
  catch(value){error(value.message);}
}
$('pebble').addEventListener('pointerup',release);
$('pebble').addEventListener('pointercancel',release);
$('pebble').addEventListener('lostpointercapture',event=>{if(pressed&&dragged)release(event);});
window.addEventListener('pointerup',release);
$('pebble').addEventListener('click',event=>event.preventDefault());
$('pebble').addEventListener('keydown',event=>{if((event.key==='Enter'||event.key===' ')&&!event.repeat){event.preventDefault();action('toggle');}});
$('pebble').addEventListener('contextmenu',event=>{event.preventDefault();action('full');});
$('collapse').onclick=()=>action('collapse');
$('full').onclick=()=>action('full');
$('stop').onclick=()=>{stopRunId=snapshot.run?.id;$('stop-confirm').hidden=false;};
$('cancel-stop').onclick=()=>{$('stop-confirm').hidden=true;};
$('confirm-stop').onclick=async()=>{
  $('confirm-stop').disabled=true;await action('stop',{runId:stopRunId});$('confirm-stop').disabled=false;$('stop-confirm').hidden=true;
};
document.addEventListener('keydown',event=>{if(event.key==='Escape')action('collapse');});
window.mini.subscribe(render);
window.mini.action('snapshot').then(render).catch(value=>error(value.message));
