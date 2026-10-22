(() => {
  const U = window.RoomUI;
  const thumbnails = new Map();
  function imageMenu(element,item) {
    element.addEventListener('contextmenu',event=>{event.preventDefault();event.stopPropagation();window.room.attachments('context-menu',{id:item.id}).catch(error=>U.toast({title:error.message,variant:'error'}));});
  }
  function imageViewer(preview,item) {
    const root=U.node('div','chat-image-viewer'), stage=U.node('div','chat-image-stage'), image=U.node('img');
    const tools=U.node('div','chat-image-tools'), percent=U.node('span','chat-image-percent');
    image.alt=preview.name;image.draggable=false;
    stage.tabIndex=0;stage.setAttribute('role','region');stage.setAttribute('aria-label','이미지 미리보기. 휠로 확대·축소, 드래그로 이동, 0으로 초기화');
    let scale=1,x=0,y=0,frame=0,drag=null;
    function paint() {
      frame=0;image.style.transform=`translate(-50%,-50%) translate(${x}px,${y}px) scale(${scale})`;
      percent.textContent=Math.round(scale*100)+'%';minus.disabled=scale<=.25;plus.disabled=scale>=8;
    }
    function schedule() {if(!frame)frame=requestAnimationFrame(paint);}
    function zoom(next,px=0,py=0) {
      next=Math.min(8,Math.max(.25,next));const ratio=next/scale;
      x=px-(px-x)*ratio;y=py-(py-y)*ratio;scale=next;schedule();
    }
    function reset() {scale=1;x=0;y=0;schedule();}
    const minus=U.button({text:'−',label:'이미지 축소',size:'icon',variant:'ghost',onClick:()=>zoom(scale/1.25)});
    const plus=U.button({icon:'add',label:'이미지 확대',size:'icon',variant:'ghost',onClick:()=>zoom(scale*1.25)});
    tools.append(minus,percent,plus,U.button({text:'화면에 맞춤',icon:'refresh',variant:'ghost',size:'sm',onClick:reset}));
    stage.append(image);root.append(stage,tools);imageMenu(stage,item);
    stage.addEventListener('wheel',event=>{event.preventDefault();const rect=stage.getBoundingClientRect();zoom(scale*Math.exp(-event.deltaY*.002),event.clientX-rect.left-rect.width/2,event.clientY-rect.top-rect.height/2);},{passive:false});
    stage.addEventListener('pointerdown',event=>{if(event.button!==0||!event.isPrimary)return;drag={id:event.pointerId,x:event.clientX,y:event.clientY,baseX:x,baseY:y};stage.setPointerCapture(event.pointerId);stage.classList.add('is-dragging');stage.focus({preventScroll:true});event.preventDefault();});
    stage.addEventListener('pointermove',event=>{if(!drag||drag.id!==event.pointerId)return;x=drag.baseX+event.clientX-drag.x;y=drag.baseY+event.clientY-drag.y;schedule();});
    function release(event) {if(drag?.id===event.pointerId){drag=null;stage.classList.remove('is-dragging');}}
    stage.addEventListener('pointerup',release);stage.addEventListener('pointercancel',release);stage.addEventListener('lostpointercapture',release);
    stage.addEventListener('dblclick',reset);
    stage.addEventListener('keydown',event=>{
      if(['+','=','-','0','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))event.preventDefault();
      if(event.key==='+'||event.key==='=')zoom(scale*1.25);else if(event.key==='-')zoom(scale/1.25);else if(event.key==='0')reset();
      else if(event.key==='ArrowLeft'){x-=30;schedule();}else if(event.key==='ArrowRight'){x+=30;schedule();}else if(event.key==='ArrowUp'){y-=30;schedule();}else if(event.key==='ArrowDown'){y+=30;schedule();}
    });
    function fit() {
      if(!image.naturalWidth)return;
      const ratio=Math.min(1,(stage.clientWidth-24)/image.naturalWidth,(stage.clientHeight-24)/image.naturalHeight);
      image.style.width=Math.max(1,image.naturalWidth*ratio)+'px';image.style.height=Math.max(1,image.naturalHeight*ratio)+'px';reset();
    }
    const observer=new ResizeObserver(fit);observer.observe(stage);image.onload=fit;image.src=preview.image;schedule();
    return {element:root,destroy(){observer.disconnect();image.onload=null;if(frame)cancelAnimationFrame(frame);}};
  }
  function attachmentPreview(item) {
    const content = U.node('div', 'chat-attachment-preview');
    const notice = U.node('p', 'ui-hint', '미리보기를 불러오고 있습니다.'); content.append(notice);
    let viewer;
    const modal = U.modal({ title: item.name, content,onClose:()=>viewer?.destroy() }); modal.element.classList.add('chat-preview-dialog'); modal.open();
    window.room.attachments('preview', { id: item.id }).then(preview => {
      if (!modal.element.open) return;
      content.replaceChildren();
      if (preview.image) {viewer=imageViewer(preview,item);content.append(viewer.element);}
      else if (preview.text !== undefined) { content.append(U.node('pre', '', preview.text)); if (preview.characters > 30000) content.append(U.node('p', 'ui-hint', '미리보기는 앞 30,000자입니다. 저장 파일에는 전체 내용이 있습니다.')); }
      else content.append(U.node('p','ui-hint','이 파일은 미리보기를 지원하지 않습니다.'));
    }).catch(error => { notice.textContent = error.message; });
  }
  function attachmentList(items, { removable = false, onRemove, disabled = false } = {}) {
    const list = U.node('div', 'chat-attachments');
    for (const item of items) {
      const chip = U.node('div', 'chat-attachment');
      chip.classList.toggle('is-image', item.kind === 'image');
      const open = U.button({ variant: 'ghost', label: item.name + ' 미리보기', onClick: () => attachmentPreview(item) });
      open.classList.add('chat-attachment-open'); open.title = item.path;
      if (item.kind === 'image') {
        imageMenu(chip,item);
        if (item.thumbnail) thumbnails.set(item.id, item.thumbnail);
        const image = U.node('img'); image.alt = ''; open.append(image);
        if (thumbnails.has(item.id)) image.src = thumbnails.get(item.id);
        else window.room.attachments('thumbnail', { id: item.id }).then(url => { if (url) { thumbnails.set(item.id, url); image.src = url; } }).catch(() => {});
      }
      else {
        const extension=(item.path||item.name).split(/[\\/]/).at(-1).match(/\.([^.]+)$/)?.[1]||(item.kind==='text'?'txt':'file');
        open.append(U.node('span','chat-file-extension',extension.toUpperCase().slice(0,6)));
      }
      const copy = U.node('span', 'chat-attachment-copy'); copy.append(U.node('strong', '', item.name), U.node('small', '', item.kind === 'text' ? Number(item.characters).toLocaleString() + '자 · 텍스트 파일' : item.kind === 'image' ? '이미지' : '파일 경로'));
      open.append(copy); chip.append(open);
      if(item.kind!=='image') {copy.lastChild.textContent=item.path;copy.lastChild.title=item.path;}
      if (removable) chip.append(U.button({ icon: 'close', size: 'icon', variant: 'ghost', label: item.name + ' 첨부 제거', disabled, onClick: () => onRemove(item.id) }));
      list.append(chip);
    }
    return list;
  }
  function chatInput({ element, textarea, submit, header, controls, status, variant, glass, label = '메시지', placeholder, onSubmit, maxLength = 24000 } = {}) {
    const root = element || U.node('div'); root.className = 'ui-chat-input';
    U.appearance(root, { variant, glass });
    textarea ||= U.node('textarea'); submit ||= U.button({ icon: 'arrow_forward', size: 'icon', variant: 'primary', label: '메시지 보내기' });
    textarea.className = 'ui-chat-textarea'; textarea.rows = 2; textarea.maxLength = maxLength; textarea.setAttribute('aria-label', label);
    if (placeholder) textarea.placeholder = placeholder;
    submit.classList.add('ui-chat-send');
    submit.replaceChildren(U.icon('arrow_forward'));
    const tray = U.node('div', 'ui-chat-tray'), footer = U.node('div', 'ui-chat-footer'), tools = U.node('div', 'ui-chat-tools');
    const feedback = status || U.node('span', 'ui-chat-feedback'); feedback.setAttribute('role', 'status');
    feedback.classList.add('ui-chat-feedback');
    let draft = { text: textarea.value, attachments: [], pending: 0 }, busy = false, disabled = false, traySignature = '';
    let running = false, onStop;
    const stop = U.button({text:'중단',variant:'outline',size:'sm',onClick:()=>{if(running && !disabled)onStop?.();}});
    stop.classList.add('ui-chat-stop'); stop.hidden = true; stop.title = '작업 중단 · Esc';
    const stopMark = U.node('span','ui-chat-stop-mark'); stopMark.setAttribute('aria-hidden','true'); stop.prepend(stopMark);
    let attachmentFeedback = null, previousFeedback = feedback.textContent;
    function resize() { textarea.style.height = '0px'; textarea.style.height = Math.min(220, Math.max(64, textarea.scrollHeight)) + 'px'; }
    function refresh() {
      const signature = JSON.stringify([draft.attachments.map(item => [item.id, item.thumbnail]), busy, disabled]);
      if (signature !== traySignature) {
        tray.replaceChildren(attachmentList(draft.attachments, { removable: true, disabled: busy || disabled, onRemove: id => { draft.attachments = draft.attachments.filter(item => item.id !== id); refresh(); } }));
        traySignature = signature;
      }
      tray.hidden = !draft.attachments.length;
      submit.disabled = disabled || busy || !!draft.pending;
      stop.disabled = disabled; stop.hidden = !running;
      textarea.disabled = disabled;
      attach.disabled = disabled || busy;
      root.dataset.busy = String(busy || !!draft.pending);
      const notice = draft.pending ? '첨부를 준비하고 있습니다…' : draft.attachments.length ? '첨부 ' + draft.attachments.length + '개 준비됨' : null;
      if (notice !== null) {
        if (feedback.textContent !== attachmentFeedback) previousFeedback = feedback.textContent;
        feedback.textContent = notice; attachmentFeedback = notice;
      } else if (attachmentFeedback !== null) {
        if (feedback.textContent === attachmentFeedback) feedback.textContent = previousFeedback;
        attachmentFeedback = null;
      }
    }
    function add(items, target = draft) {
      for (const item of items) {
        if (target.attachments.some(existing => existing.path === item.path)) continue;
        if (target.attachments.length >= 16) throw new Error('첨부는 최대 16개입니다.');
        target.attachments.push(item);
      }
    }
    async function work(job) {
      if (busy || disabled) return;
      const target = draft; target.pending++;
      refresh();
      try { const result = await job(); add(Array.isArray(result) ? result : [result], target); }
      catch (error) { U.toast({ title: error.message || String(error), variant: 'error' }); }
      finally { target.pending--; if (target === draft) refresh(); }
    }
    root.addEventListener('room:add-attachment',event=>work(()=>Promise.resolve([event.detail])));
    const attach = U.button({ label:'파일 첨부',icon:'add',variant:'ghost',size:'icon',onClick:()=>work(()=>window.room.attachments('choose')) });
    attach.classList.add('ui-chat-add');
    tools.append(attach); if (controls) tools.append(controls);
    footer.append(tools, feedback, stop, submit);
    root.replaceChildren();
    if (header) { const slot = U.node('div', 'ui-chat-header'); slot.append(header); root.append(slot); }
    root.append(tray, textarea, footer);
    textarea.addEventListener('input', () => { draft.text = textarea.value; resize(); });
    textarea.addEventListener('paste', event => {
      if (busy || disabled) { event.preventDefault(); return; }
      const files = [...event.clipboardData?.items || []].filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
      const images = files.filter(file => file.type.startsWith('image/'));
      if (images.length) {
        event.preventDefault();
        work(async () => {
          const result = [];
          for (const file of images) {
            if (file.size > 20 * 1024 * 1024) throw new Error('이미지는 20MB까지 첨부할 수 있습니다.');
            result.push(await window.room.attachments('image', { bytes: new Uint8Array(await file.arrayBuffer()) }));
          }
          return result;
        }); return;
      }
      if (files.length) { event.preventDefault(); work(() => window.room.attachDroppedFiles(files)); return; }
      const text = event.clipboardData?.getData('text/plain') || '';
      if (text.length >= 5000) { event.preventDefault(); work(() => window.room.attachments('text', { text })); }
    });
    root.addEventListener('dragover', event => { if ([...event.dataTransfer?.types || []].includes('Files')) { event.preventDefault(); if (!disabled && !busy) root.classList.add('is-drop-target'); } });
    root.addEventListener('dragleave', event => { if (!root.contains(event.relatedTarget)) root.classList.remove('is-drop-target'); });
    root.addEventListener('drop', event => {
      const files = [...event.dataTransfer?.files || []];
      if (!files.length) return;
      event.preventDefault(); event.stopPropagation(); root.classList.remove('is-drop-target');
      work(() => window.room.attachDroppedFiles(files));
    });
    textarea.addEventListener('keydown', event => {
      if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        if (!submit.disabled) submit.click();
      }
    });
    if (onSubmit) {
      submit.onclick = async event => { event.preventDefault(); if (busy || disabled || draft.pending) return; setBusy(true); try { const payload = await snapshot(); if (!payload.text.trim() && !payload.attachments.length) return; await onSubmit(payload); clearSubmitted(payload); } catch (error) { U.toast({ title: error.message || String(error), variant: 'error' }); } finally { setBusy(false); } };
    }
    async function snapshot() {
      if (draft.pending) throw new Error('첨부 준비가 끝난 뒤 보내주세요.');
      const target = draft;
      target.text = textarea.value;
      let text = target.text;
      const attachments = target.attachments.map(item => ({ ...item }));
      if (text.length >= 5000) {
        const attachment = await window.room.attachments('text', { text });
        add([attachment], target);
        if (target.text === text) { target.text = ''; if (target === draft) textarea.value = ''; }
        attachments.push(attachment); text = '';
        if (target === draft) { refresh(); resize(); }
      }
      return { text, attachments, draft: target };
    }
    function clearSubmitted(payload) {
      const target = payload.draft;
      if (target.text === payload.text) target.text = '';
      const sent = new Set(payload.attachments.map(item => item.id));
      target.attachments = target.attachments.filter(item => !sent.has(item.id));
      if (target === draft) { textarea.value = target.text; refresh(); resize(); }
    }
    function setBusy(value) { busy = !!value; refresh(); }
    const observer = new ResizeObserver(() => { if (root.clientWidth) resize(); }); observer.observe(root);
    refresh(); requestAnimationFrame(resize);
    return { element: root, textarea, submit, snapshot, clearSubmitted, setBusy,
      setRunning(value, stop) {
        onStop = stop;
        running = !!value;
        submit.setAttribute('aria-label','메시지 보내기'); submit.title='메시지 보내기'; refresh();
      }, setDisabled(value) { disabled = !!value; refresh(); },
      getDraft() { draft.text = textarea.value; return draft; }, setDraft(value) { draft = value || { text: '', attachments: [], pending: 0 }; textarea.value = draft.text; refresh(); resize(); },
      destroy() { observer.disconnect(); root.remove(); } };
  }
  Object.assign(U, { chatInput, attachmentList, attachmentPreview });
})();
