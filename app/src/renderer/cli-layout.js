window.RoomCliLayout = ({grid, storageKey, initialOrder = []}) => {
  const U = window.RoomUI, gap = 14, rowHeight = 64;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(storageKey) || '{}') || {}; } catch {}
  let preset = ['single','balanced','three','focus'].includes(saved.preset) ? saved.preset : 'balanced';
  let order = Array.isArray(saved.order) ? saved.order.filter(id=>typeof id==='string') : [...initialOrder];
  let sizes = saved.sizes && typeof saved.sizes==='object' && !Array.isArray(saved.sizes) ? saved.sizes : {};
  let columns = 12, gesture = null, destroyed = false;
  const cleanups = [], toolbar = U.node('details','cli-layout-settings'),toolbarBody=U.node('div','cli-layout-toolbar');
  const summary=U.node('summary','cli-layout-summary');summary.append(U.icon('tune'),document.createTextNode('CLI 배치'));
  toolbar.append(summary,toolbarBody);
  const controls = U.segmentedControl({label:'CLI 그리드 배치',value:preset,items:[{value:'single',label:'한 열'},{value:'balanced',label:'2열'},{value:'three',label:'3열'},{value:'focus',label:'큰 창 + 목록'}],onChange:value=>{
    cancel(); preset=value; sizes={};
    render(); persist();
  }});
  controls.element.classList.add('cli-layout-presets');
  const diagrams=[['single','한 열',1],['balanced','2열',2],['three','3열',3],['focus','큰 창 + 목록',3]];
  [...controls.element.querySelectorAll('button')].forEach((button,index)=>{
    const [name,label,count]=diagrams[index],diagram=U.node('span','cli-layout-mini cli-layout-mini-'+name);
    diagram.setAttribute('aria-hidden','true');for(let cell=0;cell<count;cell++)diagram.append(U.node('span'));
    button.setAttribute('aria-label',label);button.title=label;button.replaceChildren(diagram,U.node('span','sr-only',label));
  });
  toolbarBody.append(controls.element,U.button({text:'배치 초기화',icon:'refresh',variant:'ghost',size:'sm',onClick:()=>{
    cancel(); preset='balanced';sizes={};order=[...initialOrder];render();persist();
  }}),U.node('span','ui-hint','제목줄을 드래그해 이동 · 오른쪽 아래를 드래그해 크기 조절'));
  grid.classList.add('is-editable');
  function cards() { return [...grid.children]; }
  function persist() {
    order=cards().map(card=>card.dataset.workerId);
    try { localStorage.setItem(storageKey,JSON.stringify({preset,order,sizes})); } catch {}
  }
  function minimumSpan() { return columns===1 ? 1 : Math.min(columns,Math.ceil(260/((grid.clientWidth+gap)/columns))); }
  function size(card,index) {
    const stored=sizes[card.dataset.workerId], min=minimumSpan();
    let width = preset==='single'?12:preset==='three'?4:preset==='focus'?(index===0?8:4):6;
    let height = preset==='focus'&&index===0?8:4;
    if (stored && Number.isFinite(stored.width) && Number.isFinite(stored.height)) { width=stored.width;height=stored.height; }
    return {width:Math.max(min,Math.min(columns,Math.round(width))),height:Math.max(4,Math.min(16,Math.round(height)))};
  }
  function render() {
    if(destroyed)return;
    columns=grid.clientWidth<600?1:12;
    grid.style.setProperty('--cli-layout-columns',columns);
    const elements=cards();
    elements.sort((a,b)=>{
      const first=order.indexOf(a.dataset.workerId),second=order.indexOf(b.dataset.workerId);
      return (first<0?Number.MAX_SAFE_INTEGER:first)-(second<0?Number.MAX_SAFE_INTEGER:second);
    });
    for (const [index,card] of elements.entries()) {
      if(grid.children[index]!==card)grid.insertBefore(card,grid.children[index]||null);
      const value=size(card,index); card.style.gridColumn='span '+value.width;card.style.gridRow='span '+value.height;
    }
    controls.setValue(preset);
  }
  function rememberSizes() {
    for(const card of cards())if(!Object.hasOwn(sizes,card.dataset.workerId))sizes[card.dataset.workerId]={width:parseInt(card.style.gridColumn.replace('span',''),10),height:parseInt(card.style.gridRow.replace('span',''),10)};
  }
  function swapCards(first,second) {
    if(first===second||first.parentElement!==grid||second.parentElement!==grid)return;
    rememberSizes();
    const firstId=first.dataset.workerId,secondId=second.dataset.workerId;
    [sizes[firstId],sizes[secondId]]=[sizes[secondId],sizes[firstId]];
    const marker=document.createComment('CLI layout slot');
    grid.replaceChild(marker,first);grid.replaceChild(first,second);grid.replaceChild(second,marker);
    order=cards().map(card=>card.dataset.workerId);
  }
  function finish(commit=true) {
    if(!gesture)return;
    const current=gesture;gesture=null;
    if(!commit) { sizes=current.sizes;preset=current.preset;order=current.order; }
    else if(current.kind==='move'&&current.target&&current.target!==current.card) {
      swapCards(current.card,current.target);
    }
    current.card.classList.remove('is-layout-dragging');
    for(const card of cards())card.classList.remove('is-layout-target');
    document.body.classList.remove('is-cli-layout-moving','is-cli-layout-resizing');
    if(current.handle.hasPointerCapture(current.pointer))current.handle.releasePointerCapture(current.pointer);
    render();if(commit)persist();
  }
  function cancel() { finish(false); }
  function start(event,card,handle,kind) {
    if(gesture||event.button!==0||!event.isPrimary||event.target.closest('button,input,select,a')&&kind==='move')return;
    event.preventDefault();event.stopPropagation();
    const rect=card.getBoundingClientRect();
    gesture={kind,card,handle,pointer:event.pointerId,x:event.clientX,y:event.clientY,scrollTop:grid.parentElement.scrollTop,width:rect.width,height:rect.height,sizes:JSON.parse(JSON.stringify(sizes)),preset,order:[...order],target:null,started:false};
    handle.setPointerCapture(event.pointerId);
  }
  function move(event) {
    const current=gesture;if(!current||current.pointer!==event.pointerId)return;
    if(!current.card.isConnected){cancel();return;}
    const dx=event.clientX-current.x,dy=event.clientY-current.y;
    if(!current.started&&Math.abs(dx)+Math.abs(dy)<6)return;
    current.started=true;event.preventDefault();
    document.body.classList.add(current.kind==='move'?'is-cli-layout-moving':'is-cli-layout-resizing');
    const outer=grid.parentElement.getBoundingClientRect();
    if(event.clientY>outer.bottom-40)grid.parentElement.scrollTop+=20;
    else if(event.clientY<outer.top+60)grid.parentElement.scrollTop-=20;
    if(current.kind==='resize') {
      const cell=(grid.clientWidth+gap)/columns;
      const scrollDelta=grid.parentElement.scrollTop-current.scrollTop;
      sizes[current.card.dataset.workerId]={width:Math.max(minimumSpan(),Math.min(columns,Math.round((current.width+dx+gap)/cell))),height:Math.max(4,Math.min(16,Math.round((current.height+dy+scrollDelta+gap)/(rowHeight+gap))))};
      rememberSizes();render();return;
    }
    current.card.classList.add('is-layout-dragging');
    const target=document.elementFromPoint(event.clientX,event.clientY)?.closest('.terminal-overview-card');
    for(const card of cards())card.classList.remove('is-layout-target');
    current.target=target?.parentElement===grid&&target!==current.card?target:null;
    if(current.target)current.target.classList.add('is-layout-target');
  }
  function pointerUp(event) { if(gesture?.pointer===event.pointerId){move(event);finish(true);} }
  function pointerCancel(event) { if(gesture?.pointer===event.pointerId)cancel(); }
  function escape(event) { if(gesture&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();cancel();} }
  window.addEventListener('pointermove',move,{passive:false});window.addEventListener('pointerup',pointerUp);window.addEventListener('pointercancel',pointerCancel);window.addEventListener('keydown',escape,true);window.addEventListener('blur',cancel);
  const observer=new ResizeObserver(render);observer.observe(grid);
  function add(card) {
    if(gesture?.card.dataset.workerId===card.dataset.workerId)cancel();
    const handle=U.button({variant:'ghost',size:'icon',label:'CLI 크기 조절. 방향키로도 조절할 수 있습니다.'});handle.classList.add('cli-layout-resize');
    handle.append(U.node('span'));card.append(handle);
    handle.addEventListener('pointerdown',event=>start(event,card,handle,'resize'));
    handle.addEventListener('lostpointercapture',()=>{if(gesture?.handle===handle)cancel();});
    handle.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();const current=size(card,cards().indexOf(card));
      sizes[card.dataset.workerId]={width:Math.max(minimumSpan(),Math.min(columns,current.width+(event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0))),height:Math.max(4,Math.min(16,current.height+(event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0)))};
      rememberSizes();render();persist();
    });render();
  }
  function title(card,header) {
    if(header.dataset.layoutHandle==='true')return;
    const previousTitle=header.title,previousTab=header.getAttribute('tabindex');
    header.dataset.layoutHandle='true';header.classList.add('cli-layout-drag-handle');header.tabIndex=0;header.title='드래그해 위치 변경 · Alt + 방향키로 순서 변경';
    const down=event=>start(event,card,header,'move');
    const lost=()=>{if(gesture?.handle===header)cancel();};
    const key=event=>{
      if(!event.altKey||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();const forward=['ArrowRight','ArrowDown'].includes(event.key),target=forward?card.nextElementSibling:card.previousElementSibling;
      if(target){swapCards(card,target);render();persist();}
    };
    header.addEventListener('pointerdown',down);header.addEventListener('lostpointercapture',lost);header.addEventListener('keydown',key);
    cleanups.push(()=>{header.removeEventListener('pointerdown',down);header.removeEventListener('lostpointercapture',lost);header.removeEventListener('keydown',key);header.classList.remove('cli-layout-drag-handle');delete header.dataset.layoutHandle;header.title=previousTitle;if(previousTab===null)header.removeAttribute('tabindex');else header.setAttribute('tabindex',previousTab);});
  }
  return {toolbar,add,title,refresh:render,destroy(){cancel();destroyed=true;observer.disconnect();for(const clean of cleanups)clean();window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',pointerUp);window.removeEventListener('pointercancel',pointerCancel);window.removeEventListener('keydown',escape,true);window.removeEventListener('blur',cancel);toolbar.remove();}};
};
