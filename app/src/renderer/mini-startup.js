(() => {
  if(!document.documentElement.dataset.miniWorkbench)return;
  let complete=false,panel=null;
  async function failed(value) {
    if(complete)return;
    const message=value?.message||String(value);
    if(!panel){
      panel=document.createElement('section');panel.className='mini-startup';panel.setAttribute('role','alert');
      const title=document.createElement('strong');title.textContent='미니 작업실을 열지 못했습니다';
      const detail=document.createElement('pre');detail.className='mini-startup-detail';
      const retry=document.createElement('button');retry.type='button';retry.textContent='다시 열기';retry.onclick=()=>window.room.workbench('retry');
      const close=document.createElement('button');close.type='button';close.textContent='닫기';close.onclick=()=>window.room.workbench('hide');
      panel.append(title,detail,retry,close);document.body.append(panel);
    }
    panel.querySelector('pre').textContent=message.slice(0,800);
    const rect=panel.getBoundingClientRect();
    try {
      await window.room.workbench('regions',{items:[{id:'mini-startup',x:rect.x,y:rect.y,width:rect.width,height:rect.height}],viewportWidth:innerWidth,viewportHeight:innerHeight});
      await window.room.workbench('startup-failed',{message:message.slice(0,800)});
    }catch{}
  }
  const timer=setTimeout(()=>failed('초기화가 8초 이상 진행 중입니다. 다시 열기로 재시도할 수 있습니다.'),8000);
  window.__miniStartupFailed=failed;
  window.__miniStartupDone=()=>{complete=true;clearTimeout(timer);panel?.remove();};
  window.addEventListener('error',event=>failed(new Error(event.message+' ('+(event.filename||'').split('/').pop()+':'+event.lineno+')')));
  window.addEventListener('unhandledrejection',event=>failed(event.reason));
})();
