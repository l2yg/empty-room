(() => {
  if(!document.documentElement.dataset.miniWorkbench)return;
  const chatId=new URLSearchParams(location.search).get('miniChat');
  const chatOffset=Math.max(0,Math.min(160,Number(new URLSearchParams(location.search).get('chatOffset'))||0));
  if(chatId)document.documentElement.dataset.miniChat='true';
  const storageKey=chatId?'empty-room-mini-chat-'+chatId:'empty-room-mini-panels';
  const U=window.RoomUI,panels=new Map(),root=U.node('div','floating-workbench');
  const showToast=U.toast;
  U.toast=options=>showToast({...options,position:'top-center'});
  const names={chat:'대화',agents:'에이전트',sessions:'세션',approvals:'승인',settings:'작업 설정'};
  const icons={chat:'terminal',sessions:'content_copy',agents:'groups',approvals:'check',settings:'settings'};
  let visible=true,ready=false,paintFrame=null,drag=null,pointerHeld=false,regionSignature='';
  let saved={};try{const value=JSON.parse(localStorage.getItem(storageKey)||'{}');if(value&&typeof value==='object')saved=value;}catch{}
  let chatIds=Array.isArray(saved._chats)?saved._chats.filter(id=>typeof id==='string'):[];
  let minimized=saved._minimized===true;
  let desktop=null;
  let launchArea=null;
  const placements=new Set();
  let layoutReady=false;
  let revealing=false,revealToken=0,revealAnimations=[];
  let overview=false,chatLayout=null;
  const glides=new Map();
  let dockSnap=null,dockSnapToken=0;
  const highlights=new WeakMap();
  const cliOpening=new Map();
  function highlight(node) {
    highlights.get(node)?.cancel();
    if(node.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const style=getComputedStyle(node),borderColor=style.borderColor,boxShadow=style.boxShadow;
    const animation=node.animate([
      {borderColor,boxShadow},
      {borderColor:'#ffe0a9dd',boxShadow:'0 4px 18px #edc78d66',offset:.3},
      {borderColor,boxShadow}
    ],{duration:900,easing:'ease-out'});
    highlights.set(node,animation);
    animation.finished.catch(()=>{}).finally(()=>{if(highlights.get(node)===animation)highlights.delete(node);});
  }
  function placeChat(area) {
    if(!chatId||!area||!desktop)return;
    const panel=panels.get('chat').root,left=area.x-desktop.bounds.x,top=area.y-desktop.bounds.y;
    const width=Math.min(panel.offsetWidth,area.width-24),height=Math.min(panel.offsetHeight,area.height-24);
    const onDisplay=panel.offsetLeft+panel.offsetWidth/2>=left&&panel.offsetLeft+panel.offsetWidth/2<left+area.width&&panel.offsetTop+panel.offsetHeight/2>=top&&panel.offsetTop+panel.offsetHeight/2<top+area.height;
    panel.style.width=width+'px';panel.style.height=height+'px';
    panel.style.left=Math.max(left+12,Math.min(left+area.width-width-12,onDisplay?panel.offsetLeft:left+(area.width-width)/2))+'px';
    panel.style.top=Math.max(top+12,Math.min(top+area.height-height-12,onDisplay?panel.offsetTop:top+64+chatOffset))+'px';
    persist();regions();
  }
  async function reveal() {
    const token=++revealToken;revealing=true;
    await Promise.allSettled([...placements]);
    revealAnimations.forEach(animation=>animation.cancel());
    const nodes=[...panels.values()].map(item=>item.root).concat(chatId?[]:[dock]).filter(node=>!node.hidden&&node.getBoundingClientRect().width>0);
    revealAnimations=matchMedia('(prefers-reduced-motion: reduce)').matches?[]:nodes.map(node=>{
      const animation=node.animate([{opacity:0,transform:'translateY(6px)'},{opacity:1,transform:'none'}],{duration:220,easing:'cubic-bezier(.16,1,.3,1)',fill:'both'});
      animation.finished.catch(()=>{});animation.pause();return animation;
    });
    const animations=[...revealAnimations];
    if(token!==revealToken){animations.forEach(animation=>animation.cancel());return false;}
    const shown=await call('present');
    if(!shown){animations.forEach(animation=>animation.cancel());revealing=false;return false;}
    window.__miniStartupDone?.();
    animations.forEach(animation=>animation.play());
    await Promise.all(animations.map(animation=>animation.finished.catch(()=>{})));
    animations.forEach(animation=>animation.cancel());
    if(token===revealToken){revealing=false;revealAnimations=[];if(visible)nodes.forEach(highlight);}
    return visible&&token===revealToken;
  }
  const dock=U.node('nav','floating-dock');dock.setAttribute('aria-label','미니 작업실 패널');
  dock.id='floating-dock';
  const sessionLabel=U.node('span','floating-session','새 작업');
  const sessionTime=U.node('time','floating-session-time');
  dock.append(sessionLabel,sessionTime);
  const call=(action,params={})=>window.room.workbench(action,params);
  const persist=()=>{
    if(!layoutReady)return;
    const value=Object.fromEntries([...panels].map(([id,item])=>{
      const layout=id==='chat'&&chatLayout?chatLayout:item.root.style;
      return [id,{x:parseFloat(layout.left),y:parseFloat(layout.top),width:parseFloat(layout.width),height:parseFloat(layout.height),z:Number(item.root.style.zIndex)||10,pinned:item.pinned,open:item.open,...(item.kind==='cli'?{kind:'cli',runId:item.runId,workerId:item.workerId}:{})}];
    }));
    for(const [id,layout] of Object.entries(saved))if(layout?.kind==='cli'&&!panels.has(id))value[id]=layout;
    value._origin=desktop?.bounds;value._minimized=minimized;value._dock={x:parseFloat(dock.style.left),y:parseFloat(dock.style.top),z:Number(dock.style.zIndex)||10};
    value._chats=chatIds;
    try{localStorage.setItem(storageKey,JSON.stringify(value));}catch{}
  };
  function regions() {
    if(!visible)return;
    const items=[...document.querySelectorAll('.floating-panel:not([hidden]),.floating-dock,.mini-startup,dialog[open],[popover]:popover-open,.ui-toast')].map(node=>{
      const rect=node.getBoundingClientRect();return {id:node.id||'',x:rect.x,y:rect.y,width:rect.width,height:rect.height};
    }).filter(item=>item.width>0&&item.height>0).slice(0,40);
    const params={items,viewportWidth:window.innerWidth,viewportHeight:window.innerHeight,detailsOpen:[...panels.values()].some(item=>!item.root.hidden&&item.root.dataset.closing!=='true'),modal:!!document.querySelector('dialog[open]'),dragging:!!drag||pointerHeld},signature=JSON.stringify(params);
    if(signature===regionSignature)return;regionSignature=signature;
    call('regions',params).catch(()=>{});
  }
  function fit(item) {
    const width=window.innerWidth,height=window.innerHeight;
    item.root.style.maxWidth=(item.root.id==='floating-settings'?Math.min(520,width):width)+'px';item.root.style.maxHeight=height+'px';
    item.root.style.left=Math.max(0,Math.min(item.root.offsetLeft,width-item.root.offsetWidth))+'px';
    item.root.style.top=Math.max(0,Math.min(item.root.offsetTop,height-item.root.offsetHeight))+'px';
  }
  function keepOnDisplay(node) {
    if(!desktop)return;
    const x=node.offsetLeft,y=node.offsetTop;
    const areas=desktop.areas.map(area=>({...area,x:area.x-desktop.bounds.x,y:area.y-desktop.bounds.y}));
    if(areas.some(area=>x>=area.x&&x+Math.min(node.offsetWidth,80)<=area.x+area.width&&y>=area.y&&y+40<=area.y+area.height))return;
    const nearest=areas.reduce((best,area)=>{
      const distance=Math.hypot(x-Math.max(area.x,Math.min(x,area.x+area.width-80)),y-Math.max(area.y,Math.min(y,area.y+area.height-40)));
      return !best||distance<best.distance?{...area,distance}:best;
    },null);
    if(nearest){node.style.left=Math.max(nearest.x,Math.min(x,nearest.x+nearest.width-Math.min(node.offsetWidth,80)))+'px';node.style.top=Math.max(nearest.y,Math.min(y,nearest.y+nearest.height-40))+'px';}
  }
  function stopGlide(node) {
    if(node===dock){dockSnapToken++;if(dockSnap!==null){cancelAnimationFrame(dockSnap);dockSnap=null;persist();}}
    const motion=glides.get(node);if(!motion)return;
    cancelAnimationFrame(motion.frame);glides.delete(node);persist();
  }
  function stopGlides() {for(const node of [...glides.keys()])stopGlide(node);stopGlide(dock);}
  async function settleDock() {
    const token=++dockSnapToken;
    try {
      regions();
      const target=await call('snap-dock',{x:dock.offsetLeft,y:dock.offsetTop,width:dock.offsetWidth,height:dock.offsetHeight,viewportWidth:window.innerWidth,viewportHeight:window.innerHeight});
      if(!target||token!==dockSnapToken||!visible||drag)return false;
      const startX=parseFloat(dock.style.left),startY=parseFloat(dock.style.top),start=performance.now();
      const moved=Math.hypot(target.x-startX,target.y-startY)>.5;
      if(!moved){persist();return true;}
      const finish=()=>{
        dockSnap=null;persist();regions();
        dock.classList.remove('is-settled');
        if(target.topPinned)requestAnimationFrame(()=>{if(token===dockSnapToken)dock.classList.add('is-settled');});
      };
      if(matchMedia('(prefers-reduced-motion: reduce)').matches){dock.style.left=target.x+'px';dock.style.top=target.y+'px';finish();return true;}
      const tick=time=>{
        if(token!==dockSnapToken)return;
        const progress=Math.min(1,(time-start)/420),eased=1-Math.pow(1-progress,4);
        dock.style.left=startX+(target.x-startX)*eased+'px';dock.style.top=startY+(target.y-startY)*eased+'px';regions();
        if(progress<1)dockSnap=requestAnimationFrame(tick);else finish();
      };
      dockSnap=requestAnimationFrame(tick);
      return true;
    }catch(error){toast(error);return false;}
  }
  function sampleDrag(node) {
    if(!drag)return;
    const time=performance.now();
    drag.samples||=[];drag.samples.push({x:node.offsetLeft,y:node.offsetTop,time});
    drag.samples=drag.samples.filter(sample=>time-sample.time<=100);
  }
  function glide(node,gesture,event) {
    stopGlide(node);keepOnDisplay(node);
    const finish=()=>{keepOnDisplay(node);persist();regions();if(node===dock&&event.type==='pointerup')settleDock();};
    if(event.type!=='pointerup'||matchMedia('(prefers-reduced-motion: reduce)').matches){finish();return;}
    const first=gesture.samples?.[0],last=gesture.samples?.at(-1),elapsed=last&&first?last.time-first.time:0;
    let vx=elapsed>0?(last.x-first.x)/elapsed*.55:0,vy=elapsed>0?(last.y-first.y)/elapsed*.55:0;
    const maxX=Math.max(0,window.innerWidth-node.offsetWidth),maxY=Math.max(0,window.innerHeight-node.offsetHeight);
    const x=node.offsetLeft<=12?0:node.offsetLeft>=maxX-12?maxX:node.offsetLeft;
    const y=node.offsetTop<=12?0:node.offsetTop>=maxY-12?maxY:node.offsetTop;
    if(x!==node.offsetLeft||y!==node.offsetTop||x===0||x===maxX||y===0||y===maxY){node.style.left=x+'px';node.style.top=y+'px';finish();return;}
    const speed=Math.hypot(vx,vy);if(speed>.9){vx*=.9/speed;vy*=.9/speed;}
    if(Math.hypot(node.offsetLeft-gesture.left,node.offsetTop-gesture.top)<=5||Math.hypot(vx,vy)<=.08){finish();return;}
    const motion={x:node.offsetLeft,y:node.offsetTop,vx,vy,time:performance.now(),frame:null};glides.set(node,motion);
    const tick=time=>{
      if(glides.get(node)!==motion)return;
      const dt=Math.min(32,Math.max(0,time-motion.time));motion.time=time;
      const damping=Math.exp(-.01*dt),distance=(1-damping)/.01;
      motion.x+=motion.vx*distance;motion.y+=motion.vy*distance;motion.vx*=damping;motion.vy*=damping;
      const edge=motion.x<=0||motion.x>=maxX||motion.y<=0||motion.y>=maxY;
      motion.x=Math.max(0,Math.min(maxX,motion.x));motion.y=Math.max(0,Math.min(maxY,motion.y));
      node.style.left=motion.x+'px';node.style.top=motion.y+'px';regions();
      if(edge||Math.hypot(motion.vx,motion.vy)<.018){glides.delete(node);finish();return;}
      motion.frame=requestAnimationFrame(tick);
    };
    motion.frame=requestAnimationFrame(tick);
  }
  function applyDesktop(value) {
    stopGlides();
    const previous=desktop?.bounds||saved._origin;
    desktop=value;
    const dx=previous?previous.x-value.bounds.x:0,dy=previous?previous.y-value.bounds.y:0;
    for(const node of [...panels.values()].map(item=>item.root).concat(dock)) {
      node.style.left=(parseFloat(node.style.left)||0)+dx+'px';node.style.top=(parseFloat(node.style.top)||0)+dy+'px';
      if(!node.hidden)keepOnDisplay(node);
    }
    for(const item of panels.values())if(!item.root.hidden)fit(item);
    fitDock();regions();
  }
  function resizeHandles(node,item=null) {
    for(const edge of ['n','s','e','w','ne','nw','se','sw']) {
      const handle=U.node('div','floating-resize floating-resize-'+edge);handle.setAttribute('aria-hidden','true');
      node.append(handle);
      handle.addEventListener('pointerdown',event=>{
        if(event.button!==0)return;
        stopGlide(node);
        event.preventDefault();handle.setPointerCapture(event.pointerId);
        drag={resize:node,edge,x:event.clientX,y:event.clientY,left:node.offsetLeft,top:node.offsetTop,width:node.offsetWidth,height:node.offsetHeight};regions();
      });
      handle.addEventListener('pointermove',event=>{
        if(drag?.resize!==node||drag.edge!==edge)return;
        const dx=event.clientX-drag.x,dy=event.clientY-drag.y,minWidth=item?250:280,minHeight=item?220:44;
        let left=drag.left,top=drag.top,right=drag.left+drag.width,bottom=drag.top+drag.height;
        if(edge.includes('w'))left=Math.max(0,Math.min(right-minWidth,drag.left+dx));
        if(edge.includes('n'))top=Math.max(0,Math.min(bottom-minHeight,drag.top+dy));
        if(edge.includes('e'))right=Math.min(window.innerWidth,Math.max(left+minWidth,drag.left+drag.width+dx));
        if(edge.includes('s'))bottom=Math.min(window.innerHeight,Math.max(top+minHeight,drag.top+drag.height+dy));
        Object.assign(node.style,{left:left+'px',top:top+'px',width:right-left+'px',height:node===dock?'auto':bottom-top+'px'});regions();
      });
      const release=()=>{if(drag?.resize!==node)return;drag=null;keepOnDisplay(node);persist();regions();};
      handle.addEventListener('pointerup',release);handle.addEventListener('pointercancel',release);handle.addEventListener('lostpointercapture',release);
    }
  }
  function open(id,remember=true) {
    if(!chatId&&id==='chat'&&state.selected){
      panels.get('chat').open=false;close('chat',false);terminalWorkspace?.setWorkspace(null);persist();
      call('open-chat',{runId:state.selected}).catch(toast);return;
    }
    const item=panels.get(id);if(!item)return;
    const newlyOpened=item.root.hidden||item.root.dataset.closing==='true';
    clearTimeout(item.closeTimer);item.root.hidden=false;item.root.inert=false;item.root.dataset.closing='false';
    item.button.setAttribute('aria-pressed','true');if(remember)item.root.style.zIndex=String(++front);
    if(remember){item.open=true;minimized=false;}
    fit(item);keepOnDisplay(item.root);paint();regions();document.dispatchEvent(new Event('room:workspace-visible'));
    if(id==='chat')placeChat(launchArea);
    if(newlyOpened){
      const version=(item.placementVersion||0)+1;item.placementVersion=version;item.root.style.visibility='hidden';
      const pending=call('place-panel',{id:item.root.id,x:item.root.offsetLeft,y:item.root.offsetTop,width:item.root.offsetWidth,height:item.root.offsetHeight}).then(target=>{
        if(item.placementVersion!==version)return;
        if(target){item.root.style.left=target.x+'px';item.root.style.top=target.y+'px';}
        item.root.style.visibility='';persist();regions();if(layoutReady&&!revealing)highlight(item.root);
      }).catch(error=>{item.root.style.visibility='';toast(error);}).finally(()=>placements.delete(pending));
      placements.add(pending);
    }else if(layoutReady&&!revealing)highlight(item.root);
    if(remember)persist();
  }
  function close(id,remember=true) {
    const item=panels.get(id);if(!item||item.root.hidden)return;
    stopGlide(item.root);
    if(remember)item.open=false;
    item.root.dataset.closing='true';item.root.inert=true;item.button.setAttribute('aria-pressed','false');
    if(item.kind==='cli')terminalWorkspace.unpin(item.body);
    persist();
    clearTimeout(item.closeTimer);item.closeTimer=setTimeout(()=>{
      item.root.hidden=true;paint();regions();
      if(chatId&&remember&&![...panels.values()].some(panel=>!panel.root.hidden&&panel.root.dataset.closing!=='true'))call('hide').catch(toast);
    },220);
  }
  function loose() {for(const [id,item] of panels)if(!item.pinned)close(id,false);}
  function restore() {
    if(chatId){minimized=false;open('chat',false);for(const item of panels.values())if(item.kind==='cli'&&item.open)openCli(item.workerId,item.runId).catch(toast);return;}
    for(const [id,item] of panels)if(item.open&&!minimized){if(item.kind==='cli')openCli(item.workerId,item.runId).catch(toast);else open(id,false);}
    paint();regions();
  }
  let front=10;
  const sizes={chat:[600,620,310,90],sessions:[280,440,22,90],agents:[310,450,940,90],approvals:[390,360,900,550],settings:[520,630,560,130]};
  dock.insertBefore(U.button({icon:'add',variant:'ghost',size:'icon',label:'새 작업',onClick:()=>newTask().catch(toast)}),sessionLabel);
  for(const id of Object.keys(names)) {
    const panel=U.node('section','floating-panel');panel.id='floating-'+id;panel.hidden=true;panel.inert=true;
    panel.setAttribute('aria-label',names[id]);
    const defaults=sizes[id],layout=saved[id]||{};
    for(const [key,index] of [['width',0],['height',1],['left',2],['top',3]]) {
      const value=layout[key==='left'?'x':key==='top'?'y':key];
      panel.style[key]=(Number.isFinite(value)?Math.max(0,value):defaults[index]+(chatId&&id==='chat'&&index>=2?chatOffset:0))+'px';
    }
    const header=U.node('header','floating-panel-heading'),title=U.node('strong','',names[id]);
    header.append(U.icon(icons[id]),title);
    const pin=U.button({text:'고정',variant:'ghost',size:'sm',label:names[id]+' 패널 고정'});
    const dismiss=U.button({icon:'close',variant:'ghost',size:'icon',label:names[id]+' 패널 닫기',onClick:event=>{event.preventDefault();event.stopPropagation();close(id);}});
    const body=U.node('div','floating-panel-body');
    const button=U.button({icon:icons[id],text:names[id],variant:'ghost',size:'sm',onClick:()=>panel.hidden||panel.dataset.closing==='true'?open(id):close(id)});
    button.setAttribute('aria-pressed','false');button.setAttribute('aria-controls',panel.id);if(!['settings','approvals'].includes(id))dock.append(button);
    button.setAttribute('aria-label',names[id]);button.title=names[id];
    if(id==='chat')button.classList.add('floating-dock-tools-start');
    const item={root:panel,body,button,pinned:layout.pinned===true,open:typeof layout.open==='boolean'?layout.open:id==='chat'};panels.set(id,item);
    if(['settings','approvals'].includes(id))item.open=false;
    const z=Number.isFinite(layout.z)?Math.max(1,Math.min(100000,layout.z)):++front;panel.style.zIndex=String(z);front=Math.max(front,z);
    pin.setAttribute('aria-pressed',String(item.pinned));
    pin.onclick=()=>{item.pinned=!item.pinned;pin.setAttribute('aria-pressed',String(item.pinned));persist();};
    if(id==='chat')header.append(U.button({icon:'groups',text:'에이전트',variant:'ghost',size:'sm',label:'에이전트 목록 열기',onClick:()=>call('open-agents').catch(toast)}));
    header.append(pin,dismiss);panel.append(header,body);root.append(panel);
    panel.addEventListener('pointerdown',()=>{stopGlide(panel);panel.style.zIndex=String(++front);persist();});
    header.addEventListener('pointerdown',event=>{
      if(event.button!==0||event.target.closest('button'))return;
      event.preventDefault();header.setPointerCapture(event.pointerId);
      drag={item,header,x:event.clientX,y:event.clientY,left:panel.offsetLeft,top:panel.offsetTop};panel.classList.add('is-moving');
      sampleDrag(panel);
    });
    header.addEventListener('pointermove',event=>{
      if(drag?.item!==item)return;
      panel.style.left=Math.max(0,Math.min(window.innerWidth-panel.offsetWidth,drag.left+event.clientX-drag.x))+'px';
      panel.style.top=Math.max(0,Math.min(window.innerHeight-panel.offsetHeight,drag.top+event.clientY-drag.y))+'px';sampleDrag(panel);regions();
    });
    const release=event=>{if(drag?.item!==item)return;sampleDrag(panel);const gesture=drag;drag=null;panel.classList.remove('is-moving');glide(panel,gesture,event);regions();};
    header.addEventListener('pointerup',release);header.addEventListener('pointercancel',release);header.addEventListener('lostpointercapture',release);
    resizeHandles(panel,item);
    new ResizeObserver(()=>{if(!panel.hidden){fit(item);persist();regions();}}).observe(panel);
  }
  const minimize=U.button({text:'전체 접기',icon:'expand_more',variant:'ghost',size:'sm',onClick:()=>{
    minimized=!minimized;
    if(minimized){for(const id of panels.keys())close(id,false);}else restore();
    call('collapse-chats',{collapsed:minimized}).catch(toast);
    persist();paint();
  }});
  dock.append(minimize);
  const appOpen=U.button({text:'앱 열기',label:'앱 열기',variant:'ghost',size:'sm',onClick:()=>call('full').catch(toast)});
  const appSymbol=U.node('span','floating-app-symbol');appSymbol.setAttribute('aria-hidden','true');appOpen.prepend(appSymbol);dock.append(appOpen);
  dock.append(U.button({icon:'close',variant:'ghost',size:'icon',label:'미니 작업실 모두 접기',onClick:()=>call('hide').catch(toast)}));
  root.append(dock);document.body.append(root);
  for(const button of dock.querySelectorAll('button'))if(!button.hasAttribute('aria-label')){button.setAttribute('aria-label',button.textContent.trim());button.title=button.textContent.trim();}
  function fitDock() {
    dock.style.height='auto';
    dock.style.transform='none';
    if(!desktop)return;
    const x=Number.isFinite(parseFloat(dock.style.left))?parseFloat(dock.style.left):(window.innerWidth-dock.offsetWidth)/2;
    const y=Number.isFinite(parseFloat(dock.style.top))?parseFloat(dock.style.top):12;
    const area=desktop?.areas.map(value=>({...value,x:value.x-desktop.bounds.x,y:value.y-desktop.bounds.y})).find(value=>x+dock.offsetWidth/2>=value.x&&x+dock.offsetWidth/2<value.x+value.width&&y>=value.y&&y<value.y+value.height);
    dock.style.maxWidth=Math.max(280,(area?.width||window.innerWidth)-16)+'px';
    dock.style.transform='none';dock.style.left=Math.max(0,Math.min(window.innerWidth-dock.offsetWidth,x))+'px';
    dock.style.top=Math.max(0,Math.min(window.innerHeight-dock.offsetHeight,y))+'px';
  }
  if(Number.isFinite(saved._dock?.x))dock.style.left=saved._dock.x+'px';
  if(Number.isFinite(saved._dock?.y))dock.style.top=saved._dock.y+'px';
  const dockZ=Number.isFinite(saved._dock?.z)?Math.max(1,Math.min(100000,saved._dock.z)):++front;
  dock.style.zIndex=String(dockZ);front=Math.max(front,dockZ);
  fitDock();
  new ResizeObserver(()=>{if(layoutReady&&visible&&!chatId){fitDock();persist();regions();}}).observe(dock);
  dock.addEventListener('pointerdown',()=>{stopGlide(dock);dock.style.zIndex=String(++front);persist();});
  dock.addEventListener('pointerdown',event=>{
    if(event.button!==0||event.target.closest('button,.floating-resize'))return;
    event.preventDefault();dock.setPointerCapture(event.pointerId);
    drag={dock:true,x:event.clientX,y:event.clientY,left:dock.offsetLeft,top:dock.offsetTop};dock.classList.add('is-moving');regions();
    sampleDrag(dock);
  });
  dock.addEventListener('pointermove',event=>{
    if(!drag?.dock)return;
    dock.style.left=drag.left+event.clientX-drag.x+'px';dock.style.top=drag.top+event.clientY-drag.y+'px';fitDock();sampleDrag(dock);regions();
  });
  const releaseDock=event=>{
    if(!drag?.dock)return;
    sampleDrag(dock);const gesture=drag;drag=null;dock.classList.remove('is-moving');regions();
    if(event.type!=='pointerup'){glide(dock,gesture,event);return;}
    const pending=settleDock(),token=dockSnapToken;
    pending.then(snapped=>{if(!snapped&&token===dockSnapToken&&visible&&!drag)glide(dock,gesture,event);});
  };
  dock.addEventListener('pointerup',releaseDock);dock.addEventListener('pointercancel',releaseDock);dock.addEventListener('lostpointercapture',releaseDock);
  dock.addEventListener('animationend',event=>{if(event.animationName==='dock-settle-glow')dock.classList.remove('is-settled');});

  const sessions=panels.get('sessions').body;
  sessions.append(U.button({text:'새 작업',icon:'add',variant:'primary',onClick:()=>newTask().catch(toast)}),$('history'));
  const conversation=document.querySelector('.coordinator-conversation'),home=$('home-view');
  const roomTools=document.querySelector('.room-header-actions');
  panels.get('chat').body.append(roomTools,home,conversation);
  const team=document.querySelector('.room-team'),teamEmpty=U.node('p','floating-empty','세션을 선택하거나 새 작업을 시작해주세요.');
  panels.get('agents').body.append(teamEmpty,team);
  const approvals=$('approval-panel'),approvalEmpty=U.node('p','floating-empty','현재 확인이 필요한 요청이 없습니다.');
  panels.get('approvals').body.append(approvalEmpty);conversation.append(approvals);
  const settings=panels.get('settings').body,connectionDetails=document.createElement('details');
  connectionDetails.append(U.node('summary','','도구 연결 · 앱 설정'),$('settings-view'));
  const project=U.button({text:'프로젝트 폴더 변경',icon:'folder',variant:'outline',onClick:()=>$('choose-project').click()});
  const projectLabel=U.node('p','floating-project');
  settings.append(project,projectLabel,$('home-settings-trigger'),$('worker-settings'),connectionDetails);
  const teamSummary=document.querySelector('.home-team-summary');
  if(teamSummary)teamSummary.onclick=()=>open('settings');

  async function select(runId) {
    document.querySelectorAll('[popover]:popover-open').forEach(node=>node.hidePopover());
    state.selected=runId;bridge.applying=true;
    try {await showPage(runId?'workspace':'home',{record:false});render();}
    finally {bridge.applying=false;paint();}
  }
  async function newTask() {await call('select',{runId:null});await select(null);open('chat');}
  async function openCli(workerId,runId=state.selected) {
    const key=runId+':'+workerId;if(cliOpening.has(key))return cliOpening.get(key);
    const pending=mountCli(workerId,runId);cliOpening.set(key,pending);
    try{return await pending;}finally{cliOpening.delete(key);}
  }
  async function mountCli(workerId,runId) {
    if(!chatId){await call('open-chat',{runId,workerId});return;}
    await workspace?.closeOverview();
    const run=state.runs.get(runId);if(!run)return;
    const worker=run.workers.find(item=>item.id===workerId),key='cli:'+runId+':'+workerId;
    const sessionId=terminalWorkspace.sessions().findLast(item=>item.runId===runId&&item.workerId===workerId)?.id||(workerId==='coordinator'?run.coordinatorTerminalSessionId:worker?.terminalSessionId);
    if(!sessionId){toast('CLI가 준비되면 다시 열어주세요.');return;}
    let item=panels.get(key);
    if(!item){
      const panel=U.node('section','floating-panel floating-cli-panel');panel.id='floating-cli-'+panels.size;panel.hidden=true;
      const header=U.node('header','floating-panel-heading'),title=U.node('strong','',(workerId==='coordinator'?'코디네이터':worker?.role||workerId)+' · CLI');
      const body=U.node('div','floating-panel-body floating-cli-host'),button=U.button({text:'CLI',variant:'ghost'});
      header.append(U.icon('terminal'),title,U.button({icon:'close',variant:'ghost',size:'icon',label:'CLI 창 닫기',onClick:event=>{event.preventDefault();event.stopPropagation();close(key);}}));panel.append(header,body);root.append(panel);
      const layout=saved[key]||{},base=panels.get('chat').root,offset=24+(panels.size-5)*28;
      Object.assign(panel.style,{width:(layout.width||640)+'px',height:(layout.height||460)+'px',left:(Number.isFinite(layout.x)?layout.x:base.offsetLeft+offset)+'px',top:(Number.isFinite(layout.y)?layout.y:base.offsetTop+offset)+'px',zIndex:String(layout.z||++front)});
      item={root:panel,body,button,pinned:false,open:true,kind:'cli',runId,workerId};panels.set(key,item);
      panel.addEventListener('pointerdown',()=>{stopGlide(panel);panel.style.zIndex=String(++front);persist();});
      header.addEventListener('pointerdown',event=>{
        if(event.button!==0||event.target.closest('button'))return;
        event.preventDefault();header.setPointerCapture(event.pointerId);
        drag={item,x:event.clientX,y:event.clientY,left:panel.offsetLeft,top:panel.offsetTop};panel.classList.add('is-moving');sampleDrag(panel);regions();
      });
      header.addEventListener('pointermove',event=>{
        if(drag?.item!==item)return;
        panel.style.left=Math.max(0,Math.min(window.innerWidth-panel.offsetWidth,drag.left+event.clientX-drag.x))+'px';
        panel.style.top=Math.max(0,Math.min(window.innerHeight-panel.offsetHeight,drag.top+event.clientY-drag.y))+'px';sampleDrag(panel);regions();
      });
      const release=event=>{if(drag?.item!==item)return;sampleDrag(panel);const gesture=drag;drag=null;panel.classList.remove('is-moving');glide(panel,gesture,event);};
      header.addEventListener('pointerup',release);header.addEventListener('pointercancel',release);header.addEventListener('lostpointercapture',release);
      resizeHandles(panel,item);new ResizeObserver(()=>{if(!panel.hidden){fit(item);persist();regions();}}).observe(panel);
    }
    open(key);item.body.dataset.workerId=workerId;item.body.dataset.runId=runId;item.body.dataset.sessionId=sessionId;
    const mounted=await terminalWorkspace.pin(sessionId,item.body,{runId,workerId,provider:worker?.provider||run.provider,cwd:run.projectRoot});
    if(!item.open||item.root.dataset.closing==='true'){terminalWorkspace.unpin(item.body);return;}
    if(!mounted){close(key);toast('다른 CLI 보기에서 사용 중입니다. 전체 보기를 닫고 다시 열어주세요.');}
  }
  function paint() {
    if(!ready)return;
    const run=state.runs.get(state.selected);
    if(chatId){
      panels.get('chat').root.querySelector('.floating-panel-heading > strong').textContent=run?.prompt||'대화';
      panels.get('chat').root.querySelector('.floating-panel-heading > strong').title=run?.prompt||'대화';
    }
    sessionLabel.textContent=run?.prompt||'새 작업';sessionLabel.title=run?.prompt||'새 작업';
    sessionTime.textContent=run?relativeTime(run.createdAt):'';
    sessionTime.dateTime=run&&Number.isFinite(Number(run.createdAt))?new Date(run.createdAt*1000).toISOString():'';
    const minimizeLabel=minimized?'전체 복원':'전체 접기';
    minimize.replaceChildren(U.icon('expand_more'),U.node('span','',minimizeLabel));minimize.setAttribute('aria-label',minimizeLabel);minimize.title=minimizeLabel;minimize.setAttribute('aria-pressed',String(minimized));
    conversation.hidden=!run;home.hidden=!!run;roomTools.hidden=!run;team.hidden=!run;teamEmpty.hidden=!!run;
    $('settings-view').hidden=false;
    approvalEmpty.hidden=!!run?.approvals.some(item=>item.status==='pending');
    projectLabel.textContent=state.root||'프로젝트를 선택해주세요.';
    const approvalCount=run?.approvals.filter(item=>item.status==='pending').length||0;
    panels.get('approvals').button.title=approvalCount?`승인 대기 ${approvalCount}개`:'승인 요청';
    regions();
  }
  const bridge={applying:false,open,newTask,openCli};window.roomWorkbench=bridge;
  new MutationObserver(()=>{
    const next=$('room-layout').classList.contains('is-cli-overview');
    if(next===overview)return;overview=next;
    const item=panels.get('chat'),panel=item.root;
    stopGlide(panel);
    panel.classList.toggle('is-cli-overview',next);
    if(next){
      chatLayout={left:panel.style.left,top:panel.style.top,width:panel.style.width,height:panel.style.height};
      const centerX=panel.offsetLeft+panel.offsetWidth/2,centerY=panel.offsetTop+panel.offsetHeight/2;
      const area=desktop?.areas.map(value=>({...value,x:value.x-desktop.bounds.x,y:value.y-desktop.bounds.y})).find(value=>centerX>=value.x&&centerX<value.x+value.width&&centerY>=value.y&&centerY<value.y+value.height)||{x:0,y:0,width:window.innerWidth,height:window.innerHeight};
      panel.style.width=Math.min(1440,area.width-32)+'px';panel.style.height=Math.max(220,area.height-80)+'px';
      panel.style.left=area.x+(area.width-Math.min(1440,area.width-32))/2+'px';panel.style.top=area.y+40+'px';
    }else if(chatLayout){Object.assign(panel.style,chatLayout);chatLayout=null;}
    fit(item);regions();document.dispatchEvent(new Event('room:workspace-visible'));
  }).observe($('room-layout'),{attributes:true,attributeFilter:['class']});
  const schedulePaint=()=>{if(paintFrame===null)paintFrame=requestAnimationFrame(()=>{paintFrame=null;paint();});};
  document.addEventListener('room:render',schedulePaint);
  document.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||event.defaultPrevented||document.querySelector('dialog[open],[popover]:popover-open')||event.target.closest('.terminal-surface'))return;
    event.preventDefault();loose();
  });
  window.addEventListener('resize',()=>{
    if(!layoutReady||!visible||document.visibilityState==='hidden')return;
    stopGlides();for(const item of panels.values())if(!item.root.hidden)fit(item);fitDock();persist();regions();
  });
  window.addEventListener('pointerup',persist);
  window.room.subscribe(event=>{
    if(event.type==='workbench.toast-anchor'){
      const style=document.documentElement.style;
      style.setProperty('--mini-toast-left',event.x+'px');style.setProperty('--mini-toast-top',event.y+'px');
      style.setProperty('--mini-toast-width',event.width+'px');style.setProperty('--mini-toast-height',event.height+'px');
    }
    if(event.type==='workbench.occlusion')for(const node of [...panels.values()].map(item=>item.root).concat(dock))node.dataset.occluded=String(event.ids.includes(node.id));
    if(event.type==='workbench.chats'&&!chatId){chatIds=event.ids;persist();}
    if(event.type==='workbench.selection')select(event.runId).catch(toast);
    if(event.type==='workbench.open'&&layoutReady) {
      visible=true;revealing=true;launchArea=event.placement||launchArea;
      (async()=>{if(state.selected!==event.runId)await select(event.runId);restore();if(event.panel&&event.panel!=='chat')open(event.panel);placeChat(event.placement);await reveal();if(event.cliWorker){await openCli(event.cliWorker);await call('cli-consumed');}})().catch(toast);
    }
    if(event.type==='workbench.reveal'&&layoutReady){launchArea=event.placement||launchArea;if(chatId&&!event.cliWorker)open('chat');if(event.panel&&event.panel!=='chat')open(event.panel);placeChat(event.placement);call('present').then(async()=>{if(chatId)highlight(panels.get('chat').root);if(event.cliWorker){await openCli(event.cliWorker);await call('cli-consumed');}}).catch(toast);}
    if(event.type==='workbench.visibility') {visible=event.visible;regionSignature='';if(visible){paint();document.dispatchEvent(new Event('room:workspace-visible'));}else {revealToken++;revealAnimations.forEach(animation=>animation.cancel());revealAnimations=[];revealing=false;stopGlides();terminalWorkspace?.setWorkspace(null);}}
    if(event.type==='workbench.blur') {pointerHeld=false;regions();}
    if(event.type==='workbench.desktop')applyDesktop(event.desktop);
  });
  async function init() {
    if(ready)return;ready=true;
    try {
      const value=await call('init');launchArea=value.placement||null;if(value.desktop)applyDesktop(value.desktop);
      if(value.projectRoot){state.root=value.projectRoot;renderProject();}
      revealing=true;await select(chatId||value.runId);restore();if(value.panel&&value.panel!=='chat')open(value.panel);placeChat(value.placement);
      layoutReady=true;persist();const presented=await reveal();if(!presented)return;
      if(value.cliWorker){await openCli(value.cliWorker);await call('cli-consumed');}
      for(const layout of Object.values(saved))if(layout?.kind==='cli'&&layout.open&&state.runs.has(layout.runId))await openCli(layout.workerId,layout.runId);
      if(!chatId){
        if(minimized)await call('collapse-chats',{collapsed:true});
        for(const runId of [...chatIds])if(state.runs.has(runId))await call('open-chat',{runId,suspended:minimized});
      }
      persist();
    }catch(error){window.__miniStartupFailed?.(error);toast(error);}
  }
  document.addEventListener('room:loaded',init,{once:true});
  if(!state.loading)init();
  setInterval(regions,80);
  setInterval(()=>{if(visible)paint();},60000);
  window.addEventListener('pagehide',()=>{stopGlides();persist();});
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change',event=>{if(event.matches)stopGlides();});
  document.addEventListener('pointerdown',event=>{if(event.target.closest('.floating-panel,.floating-dock,dialog,[popover]')){pointerHeld=true;regions();}},true);
  const pointerReleased=()=>{pointerHeld=false;regions();};
  window.addEventListener('pointerup',pointerReleased);window.addEventListener('pointercancel',pointerReleased);
})();
