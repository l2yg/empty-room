window.RoomTerminalSessions = ({ onError }) => {
  const U = window.RoomUI;
  const sessions = new Map();
  const registry = new Map();
  const floatingHosts = new Map();
  let workspaceRun = null;
  let activityRun = null, activeWorkers = new Set();
  function syncWorking(entry) {
    const working = visible(entry) && !entry.info.exited && !entry.info.interrupted && entry.info.runId === activityRun && activeWorkers.has(entry.info.workerId);
    if (entry.working !== working) { entry.working = working; entry.card.setWorking(working); }
  }
  function setActivity(runId, workerIds) {
    activityRun = runId; activeWorkers = new Set(workerIds);
    for (const entry of sessions.values()) syncWorking(entry);
  }
  function visible(entry) {
    return !document.hidden && entry.intersecting === true && !entry.panel.hidden && (!entry.info.runId || entry.info.runId === workspaceRun);
  }
  function remember(info) {
    const previous = registry.get(info.id);
    const metadata = { ...previous, ...info, lastActivityAt:Math.max(previous?.lastActivityAt || 0, info.lastActivityAt || 0) || null }; delete metadata.snapshot;
    registry.set(info.id, metadata);
  }
  function setWorkspace(runId) {
    if (workspaceRun === runId) return;
    workspaceRun = runId;
    for (const entry of sessions.values()) updateVisibility(entry);
  }
  const visibility = new IntersectionObserver(changes => {
    for (const change of changes) {
      const entry = sessions.get(change.target.dataset.terminalId);
      if (entry) { entry.intersecting = change.isIntersecting; updateVisibility(entry); }
    }
  }, { threshold: 0 });
  document.addEventListener('visibilitychange', () => { for (const entry of sessions.values()) updateVisibility(entry); });
  let opening = false;
  const parking = U.node('div'); parking.hidden = true; document.body.append(parking);
  function fit(entry) {
    if (!entry) return;
    clearTimeout(entry.resizeTimer);
    entry.resizeTimer = setTimeout(() => resizeEntry(entry), 150);
  }
  function resizeEntry(entry) {
    if (!sessions.has(entry.info.id)) return;
    if (!visible(entry)) return;
    if (!entry || entry.panel.hidden || !entry.ready || !entry.panel.getClientRects().length || entry.panel.clientWidth < 20 || entry.panel.clientHeight < 20) return;
    const dimensions = entry.fit.proposeDimensions();
    if (!dimensions) return;
    const cols = Math.min(500, Math.max(2, dimensions.cols)), rows = Math.min(300, Math.max(1, dimensions.rows));
    if (entry.terminal.cols === cols && entry.terminal.rows === rows && entry.cols === cols && entry.rows === rows) return;
    if (entry.info.exited) {
      entry.terminal.resize(cols, rows); entry.cols = cols; entry.rows = rows;
      return;
    }
    updateVisibility(entry, true);
  }
  function data(entry, event) {
    if (!visible(entry)) return;
    if (!entry.ready) { entry.queue.push(event); return; }
    if (event.sequence <= entry.sequence) return;
    entry.sequence = event.sequence;
    entry.output.push(event.data); entry.outputBytes += event.data.length; entry.outputSequence = event.sequence;
    if (entry.outputBytes >= 65536) flushOutput(entry);
    else if (!entry.outputTimer) entry.outputTimer = setTimeout(() => flushOutput(entry), 33);
  }
  function flushOutput(entry) {
    clearTimeout(entry.outputTimer); entry.outputTimer = null;
    if (!visible(entry)) { entry.output = []; entry.outputBytes = 0; return; }
    if (!entry.output.length) return;
    const value = entry.output.join(''), sequence = entry.outputSequence;
    entry.output = []; entry.outputBytes = 0;
    entry.terminal.write(value, () => { window.room.terminal('ack', { id: entry.info.id, sequence }).catch(() => {}); });
  }
  function updateVisibility(entry, resize = false) {
    syncWorking(entry);
    clearTimeout(entry.visibilityTimer);
    if (!visible(entry)) {
      clearTimeout(entry.outputTimer); entry.outputTimer = null;
      clearTimeout(entry.resizeTimer);
      entry.output = []; entry.outputBytes = 0; entry.queue = [];
      entry.terminal.options.cursorBlink = false;
    }
    entry.visibilityTimer = setTimeout(() => {
      entry.visibilityWork = (entry.visibilityWork || Promise.resolve()).then(async () => {
        if (!sessions.has(entry.info.id) || !entry.ready) return;
        const shown = visible(entry);
        if (entry.streaming === shown && !resize) return;
        if (!shown) {
          await window.room.terminal('detach', { id: entry.info.id });
          await new Promise(resolve => entry.terminal.write('', resolve));
          if (!sessions.has(entry.info.id)) return;
          const buffer = entry.terminal.buffer.active;
          entry.savedScroll = { line: buffer.viewportY, atBottom: buffer.viewportY >= buffer.baseY };
          entry.streaming = false; entry.terminal.options.cursorBlink = false;
          return;
        }
        entry.ready = false;
        let failed = false;
        try {
          flushOutput(entry);
          await new Promise(resolve => entry.terminal.write('', resolve));
          const dimensions = entry.fit.proposeDimensions();
          const size = dimensions && !entry.info.exited ? { cols: Math.min(500, Math.max(2, dimensions.cols)), rows: Math.min(300, Math.max(1, dimensions.rows)) } : {};
          const snapshot = await window.room.terminal('attach', { id: entry.info.id, ...size });
          if (!sessions.has(entry.info.id)) return;
          if (!visible(entry)) {
            await window.room.terminal('detach', { id: entry.info.id });
            entry.streaming = false;
            return;
          }
          if (entry.info.exited) { snapshot.exited = true; snapshot.exitCode = entry.info.exitCode; }
          entry.terminal.reset();
          entry.terminal.resize(snapshot.cols, snapshot.rows);
          entry.cols = snapshot.cols; entry.rows = snapshot.rows;
          entry.info = snapshot; entry.sequence = snapshot.sequence;
          remember(snapshot); updateState(entry);
          await new Promise(resolve => entry.terminal.write(snapshot.snapshot, resolve));
          if (entry.savedScroll?.atBottom === false) entry.terminal.scrollToLine(Math.min(entry.savedScroll.line, entry.terminal.buffer.active.baseY));
          else entry.terminal.scrollToBottom();
          await window.room.terminal('ack', { id: entry.info.id, sequence: snapshot.sequence });
          entry.streaming = true;
        } catch (error) {
          failed = true;
          await window.room.terminal('detach', { id: entry.info.id }).catch(() => {});
          entry.streaming = false; entry.queue = []; entry.output = []; entry.outputBytes = 0;
          throw error;
        }
        finally {
          if (sessions.has(entry.info.id)) {
            entry.ready = true;
            for (const event of entry.queue) data(entry, event);
            entry.queue = []; fit(entry);
            entry.terminal.options.cursorBlink = visible(entry) && entry.card.writable && entry.panel.contains(document.activeElement) && !entry.info.exited;
            if (!failed) updateVisibility(entry);
          }
        }
      }).catch(error => { if (sessions.has(entry.info.id)) onError(error); });
    }, 0);
  }
  function updateState(entry) {
    syncWorking(entry);
    entry.card.setDisabled(entry.info.exited);
    entry.card.setInterrupted(entry.info.interrupted);
    entry.panel.setAttribute('aria-label', entry.info.name + (entry.info.exited ? ' · 종료된 CLI' : entry.info.interrupted ? ' · 작업 중단, CLI 유지' : ' · 실행 중'));
  }
  async function attach(info) {
    remember(info);
    if (sessions.has(info.id)) return sessions.get(info.id).readyPromise;
    const panel = U.node('div', 'terminal-surface'); panel.id = 'terminal-panel-' + info.id; panel.setAttribute('role', 'region');
    panel.hidden = true;
    panel.dataset.terminalId = info.id;
    const terminal = new Terminal({ cols: info.cols, rows: info.rows, disableStdin: true, cursorBlink: false, scrollback: 5000, fontFamily: 'Consolas, "Cascadia Mono", monospace', fontSize: 14, lineHeight: 1.2, theme: { background: '#181818', foreground: '#e4e4e4', cursor: '#f0d7b5', selectionBackground: '#6a554980' } });
    let scrollPixels = 0, wheelEncoding = 0;
    for (const [final, enabled] of [['h',true],['l',false]]) terminal.parser.registerCsiHandler({prefix:'?',final},modes=>{
      for (const mode of modes) if (mode === 1006 || mode === 1016) wheelEncoding = enabled ? mode : 0;
      return false;
    });
    terminal.parser.registerEscHandler({final:'c'},()=>{wheelEncoding=0;return false;});
    const card = U.cliCard({title:info.name,disabled:info.exited,onWheel:event=>{
      const lineHeight = terminal.options.fontSize * terminal.options.lineHeight;
      scrollPixels += event.deltaY * (event.deltaMode === 1 ? lineHeight : event.deltaMode === 2 ? terminal.rows * lineHeight : 1);
      const lines = Math.trunc(scrollPixels / lineHeight);
      if (!lines) return;
      scrollPixels -= lines * lineHeight;
      const entry = sessions.get(info.id), buffer = terminal.buffer.active;
      const tracksMouse = terminal.modes.mouseTrackingMode !== 'none';
      if (entry?.ready && !entry.info.exited && tracksMouse && (buffer.type === 'alternate' || buffer.baseY === 0 && lines < 0 || buffer.viewportY === buffer.baseY && lines > 0)) {
        const screen = terminal.element.querySelector('.xterm-screen').getBoundingClientRect();
        if (!screen.width || !screen.height) return;
        const column = Math.max(1,Math.min(terminal.cols,Math.floor((event.clientX-screen.left)/screen.width*terminal.cols)+1));
        const row = Math.max(1,Math.min(terminal.rows,Math.floor((event.clientY-screen.top)/screen.height*terminal.rows)+1));
        const direction = lines < 0 ? 64 : 65;
        const x = wheelEncoding === 1016 ? Math.max(1,Math.min(Math.ceil(screen.width),Math.floor(event.clientX-screen.left)+1)) : column;
        const y = wheelEncoding === 1016 ? Math.max(1,Math.min(Math.ceil(screen.height),Math.floor(event.clientY-screen.top)+1)) : row;
        const wheel = wheelEncoding ? '\x1b[<' + direction + ';' + x + ';' + y + 'M' : '\x1b[M' + String.fromCharCode(direction+32,Math.min(223,column)+32,Math.min(223,row)+32);
        window.room.terminal('write',{id:info.id,data:wheel.repeat(Math.min(30,Math.abs(lines)))}).catch(onError);
      } else terminal.scrollLines(lines);
    },onChange:writable=>{
      terminal.options.disableStdin = !writable;
      terminal.options.cursorBlink = writable;
      if (writable) terminal.focus(); else terminal.blur();
    }});
    panel.append(card.element);
    const fitAddon = new FitAddon.FitAddon(); terminal.loadAddon(fitAddon);
    parking.append(panel);
    const entry = { info, terminal, card, fit: fitAddon, panel, ready: true, queue: [], sequence: 0, output: [], outputBytes: 0, streaming: false, intersecting: false };
    entry.readyPromise = new Promise(resolve => { entry.finishReady = resolve; });
    sessions.set(info.id, entry);
    visibility.observe(panel);
    entry.observer = new ResizeObserver(() => fit(entry)); entry.observer.observe(card.host);
    terminal.open(card.host);
    panel.addEventListener('pointerdown', event => {
      if (event.button === 0 && card.writable && entry.ready && !entry.info.exited && card.host.contains(event.target)) terminal.focus();
    });
    panel.addEventListener('focusin', () => { terminal.options.cursorBlink = card.writable && !entry.info.exited; window.room.terminalFocus(card.writable); });
    panel.addEventListener('focusout', () => { terminal.options.cursorBlink = false; queueMicrotask(() => window.room.terminalFocus(!!document.activeElement?.closest('.terminal-surface'))); });
    terminal.onData(value => { if (card.writable && entry.ready && !entry.info.exited) window.room.terminal('write', { id: info.id, data: value }).catch(onError); });
    terminal.onBinary(value => { if (card.writable && entry.ready && !entry.info.exited) window.room.terminal('write', { id: info.id, data: value, binary: true }).catch(onError); });
    updateState(entry);
    entry.finishReady(entry);
    return entry;
  }
  window.room.subscribeTerminal(event => {
    if (event.type === 'activity') {
      const info = registry.get(event.id);
      if (info) remember({ ...info, lastActivityAt:event.lastActivityAt });
      const entry = sessions.get(event.id);
      if (entry) entry.info.lastActivityAt = event.lastActivityAt;
      document.dispatchEvent(new Event('room:terminal-activity'));
      return;
    }
    if (event.type === 'history-error') { onError(new Error(event.message)); return; }
    if (event.type === 'created') { remember(event); document.dispatchEvent(new Event('room:terminal-list')); return; }
    if (event.type === 'disconnected') { for (const info of registry.values()) info.exited = true; for (const entry of sessions.values()) { entry.info.exited = true; updateState(entry); } onError(new Error('터미널 호스트가 종료되었습니다. 앱을 다시 실행해주세요.')); document.dispatchEvent(new Event('room:terminal-list')); return; }
    if (event.type === 'exit') {
      const info = registry.get(event.id);
      if (info) remember({ ...info, exited: true, exitCode: event.exitCode, nativeSessionId: event.nativeSessionId || info.nativeSessionId, records: event.records || info.records });
    }
    if (event.type === 'state' && registry.has(event.id)) remember(event);
    const entry = sessions.get(event.id); if (!entry) { if (event.type === 'exit' || event.type === 'state') document.dispatchEvent(new Event('room:terminal-list')); return; }
    if (event.type === 'state') { entry.info = {...entry.info,...event}; updateState(entry); document.dispatchEvent(new Event('room:terminal-list')); return; }
    if (event.type === 'data') data(entry, event);
    if (event.type === 'exit') { entry.info.exited = true; entry.info.exitCode = event.exitCode; entry.info.nativeSessionId = event.nativeSessionId || entry.info.nativeSessionId; entry.info.records = event.records || entry.info.records; updateState(entry); document.dispatchEvent(new Event('room:terminal-list')); }
  });
  async function openProvider(id, projectRoot, {interactive=false} = {}) {
    if (opening) return;
    opening = true;
    try {
      const list = await window.room.terminal('list');
      const existing = list.find(info => info.provider === id && !info.runId && !info.exited && (!projectRoot || info.cwd === projectRoot));
      const refresh = () => window.room.request('cli.status').catch(onError);
      if (existing) { await openSheet(existing.id, {}, {onClose:refresh}); if(interactive)sessions.get(existing.id)?.card.setLocked(false); return; }
      const cwd = projectRoot || await window.room.chooseProject();
      if (!cwd) return;
      const info = await window.room.terminal('create', { provider: id, cwd });
      await openSheet(info.id, {}, {onClose:refresh});
      if(interactive)sessions.get(info.id)?.card.setLocked(false);
    } catch (error) { onError(error); }
    finally { opening = false; }
  }
  window.room.terminal('list').then(list => { for (const info of list) if (!registry.has(info.id)) remember(info); document.dispatchEvent(new Event('room:terminal-list')); }).catch(onError);
  async function ensure(id) {
    if (sessions.has(id)) {
      const entry = await sessions.get(id).readyPromise;
      if (!entry) throw new Error('CLI 화면을 불러오지 못했습니다.');
      return entry;
    }
    const info = registry.get(id) || (await window.room.terminal('list')).find(session => session.id === id);
    if (!info) throw new Error('CLI 세션을 찾을 수 없습니다.');
    const entry = await attach(info); if (!entry) throw new Error('CLI 화면을 불러오지 못했습니다.'); return entry;
  }
  function restore(entry, host) {
    if (!sessions.has(entry.info.id)) return;
    if (host?.isConnected && (!entry.info.runId || host.dataset.runId === entry.info.runId) && (!host.dataset.sessionId || host.dataset.sessionId === entry.info.id)) {
      host.replaceChildren(entry.panel); entry.mountHost = host; entry.panel.hidden = false;
    } else {
      parking.append(entry.panel); entry.mountHost = null; entry.panel.hidden = true;
    }
    updateVisibility(entry);
    requestAnimationFrame(() => fit(entry));
    queueMicrotask(() => document.dispatchEvent(new Event('room:terminal-placement')));
  }
  function release(host) {
    for (const entry of sessions.values()) if (entry.mountHost === host && !entry.inSheet) restore(entry, null);
  }
  async function load(id) {
    return ensure(id);
  }
  async function mount(id, host, fallback = {}) {
    if(floatingHosts.has(id)&&floatingHosts.get(id)!==host)return false;
    const workerId = host.dataset.workerId;
    const entry = await load(id, fallback);
    if(floatingHosts.has(id)&&floatingHosts.get(id)!==host)return false;
    if (host.dataset.workerId !== workerId) return false;
    if (!host.isConnected || !host.getClientRects().length || host.dataset.sessionId && host.dataset.sessionId !== id || host.dataset.runId && entry.info.runId && host.dataset.runId !== entry.info.runId) return false;
    if (entry.inSheet) return false;
    if (entry.mountHost !== host || entry.panel.parentElement !== host) { release(host); host.replaceChildren(entry.panel); entry.mountHost = host; }
    host.dataset.sessionId = entry.info.id;
    entry.panel.hidden = false; requestAnimationFrame(() => fit(entry)); return true;
  }
  async function pin(id,host,fallback={}) {
    floatingHosts.set(id,host);
    try {
      const mounted=await mount(id,host,fallback);
      if(!mounted){floatingHosts.delete(id);return false;}
      document.dispatchEvent(new Event('room:terminal-placement'));return true;
    }catch(error){floatingHosts.delete(id);throw error;}
  }
  function unpin(host) {
    for(const [id,target] of floatingHosts)if(target===host)floatingHosts.delete(id);
    release(host);document.dispatchEvent(new Event('room:terminal-placement'));
  }
  async function openSheet(id, fallback = {}, {onClose} = {}) {
    const entry = await load(id, fallback); if (entry.inSheet) return;
    updateState(entry);
    const previousHost = entry.mountHost;
    entry.inSheet = true; entry.panel.hidden = false;
    const content = U.node('div', 'terminal-sheet-content'); content.append(entry.panel);
    document.dispatchEvent(new Event('room:terminal-placement'));
    const sheet = U.bottomSheet({ title: entry.info.name + ' · CLI' + (entry.info.exited ? ' · 종료됨' : ''), size: 'lg', content, onClose: () => { entry.inSheet = false; restore(entry, previousHost); onClose?.(); } });
    sheet.open(); requestAnimationFrame(() => { fit(entry); if (entry.card.writable) entry.terminal.focus(); });
  }
  let overview = null;
  async function openAll(runId, sessionIds = [], { container: overviewHost, origins = new Map(), getSlots = () => [], onClose, onReady } = {}) {
    if (overview) return;
    if (!overviewHost) throw new Error('CLI를 표시할 페이지 영역이 필요합니다.');
    const list = await window.room.terminal('list');
    const latest = new Map();
    for (const info of [...list].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))) if (info.runId === runId || sessionIds.includes(info.id)) latest.set(info.workerId || info.id, info);
    for (const slot of getSlots()) if (!latest.has(slot.workerId)) latest.set(slot.workerId, { ...slot, id: 'slot:' + slot.workerId, placeholder: true });
    const selected = [...latest.values()].sort((a, b) => Number(b.workerId === 'coordinator') - Number(a.workerId === 'coordinator') || (a.workerId || a.id).localeCompare(b.workerId || b.id, undefined, { numeric: true }));
    if (!selected.length) throw new Error('이 작업실의 CLI 세션이 아직 없습니다.');
    const grid = U.node('div', 'terminal-overview-grid'), mounted = [], seen = new Set(), knownIds = new Set(list.map(info => info.id));
    const editor = window.RoomCliLayout({grid,storageKey:'empty-room-cli-layout:'+runId,initialOrder:selected.map(info=>info.workerId||info.id)});
    let closed = false;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    function resizeGrid() {
      editor.refresh();
    }
    async function close({ animate = true } = {}) {
      if (closed) return;
      closed = true;
      editor.destroy();
      if (animate && !reducedMotion) await Promise.all([...grid.children].map(card => {
        const origin = origins.get(card.dataset.workerId), rect = card.getBoundingClientRect();
        if (!origin || !rect.width || !rect.height) return;
        return card.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${origin.left - rect.left}px, ${origin.top - rect.top}px) scale(${origin.width / rect.width}, ${origin.height / rect.height})`, opacity: 0 }], { duration: 240, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' }).finished.catch(() => {});
      }));
      for (const { entry, previousHost } of mounted) { entry.inSheet = false; restore(entry, previousHost); }
      grid.remove(); overview = null; onClose?.();
    }
    async function addCard(info) {
      if (closed || seen.has(info.id)) return; seen.add(info.id);
      const previousCard = [...grid.children].find(card => card.dataset.workerId === (info.workerId || info.id));
      if (previousCard && previousCard.dataset.placeholder !== 'true') return;
      const card = U.node('section', 'terminal-overview-card'), heading = U.node('header');
      card.dataset.sessionId = info.id;
      card.dataset.workerId = info.workerId || info.id;
      card.dataset.placeholder = String(!!info.placeholder);
      heading.append(U.icon('terminal'), U.node('strong', '', info.workerId === 'coordinator' ? '코디네이터' : info.name), U.node('span', 'ui-hint', info.placeholder ? info.waiting || 'CLI 대기' : info.exited ? '종료됨' : '실행 중'));
      const host = U.node('div', 'terminal-overview-host'), loading = U.node('p', 'ui-hint', info.placeholder ? '배정되면 이 자리에 CLI가 연결됩니다.' : 'CLI 불러오는 중…'); host.append(loading); card.append(heading, host);
      if (previousCard) { seen.delete(previousCard.dataset.sessionId); previousCard.replaceWith(card); } else grid.append(card);
      editor.add(card); editor.title(card,heading);
      resizeGrid();
      requestAnimationFrame(() => {
        if (closed || reducedMotion) return;
        const origin = origins.get(card.dataset.workerId), rect = card.getBoundingClientRect();
        const start = origin && rect.width && rect.height ? { transform: `translate(${origin.left - rect.left}px, ${origin.top - rect.top}px) scale(${origin.width / rect.width}, ${origin.height / rect.height})`, opacity: .3 } : { transform: 'translateY(18px)', opacity: 0 };
        card.animate([start, { transform: 'none', opacity: 1 }], { duration: 420, delay: Math.min([...grid.children].indexOf(card) * 35, 210), easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
      });
      if (info.placeholder) {
        const emptyCard = U.cliCard({title:info.workerId === 'coordinator' ? '코디네이터' : info.name,disabled:true,empty:true,emptyMessage:info.workerId === 'coordinator' ? '코디네이터 CLI를 준비하고 있습니다.' : '아직 역할이 배정되지 않았습니다.\n배정되면 이곳에 CLI가 표시됩니다.'});
        host.replaceChildren(emptyCard.element); card.dataset.mounted = 'true'; editor.title(card,emptyCard.element.querySelector('header')); return;
      }
      try {
        const entry = await load(info.id); if (closed) return;
        knownIds.add(entry.info.id); seen.delete(info.id); seen.add(entry.info.id); card.dataset.sessionId = entry.info.id;
        heading.querySelector('span:last-child').textContent = entry.info.exited ? '종료됨' : '실행 중';
        if (entry.inSheet||floatingHosts.has(entry.info.id)) { loading.textContent = '다른 CLI 창에서 열려 있습니다.'; return; }
        mounted.push({ entry, previousHost: entry.mountHost }); entry.inSheet = true; entry.panel.hidden = false;
        card.dataset.mounted = 'true';
        host.replaceChildren(entry.panel); document.dispatchEvent(new Event('room:terminal-placement')); requestAnimationFrame(() => fit(entry));
        editor.title(card,entry.card.element.querySelector('header'));
      } catch (error) { loading.textContent = error.message; }
    }
    const update = () => {
      if (closed) return;
      for (const slot of getSlots()) {
        const card = [...grid.children].find(card => card.dataset.workerId === slot.workerId);
        if (!card) addCard({ ...slot, id: 'slot:' + slot.workerId, placeholder: true });
        else if (card.dataset.placeholder === 'true') { card.querySelector('header > strong').textContent = slot.name; card.querySelector('header > span:last-child').textContent = slot.waiting || 'CLI 대기'; }
      }
      for (const info of registry.values()) if (info.runId === runId && !knownIds.has(info.id) && !seen.has(info.id) && ![...grid.children].some(card => card.dataset.workerId === (info.workerId || info.id) && card.dataset.placeholder !== 'true')) addCard(info);
      grid.querySelectorAll('.terminal-overview-card').forEach(card => {
        const info = registry.get(card.dataset.sessionId);
        if (info) card.querySelector('header > span:last-child').textContent = info.exited ? '종료됨' : '실행 중';
      });
    };
    overview = { update, close }; overviewHost.append(editor.toolbar,grid);
    onReady?.(overview);
    await Promise.all(selected.map(addCard));
    return overview;
  }
  document.addEventListener('room:terminal-list', () => overview?.update());
  return { setWorkspace, setActivity, openProvider, openSheet, openAll, mount, release, pin, unpin, sessions: () => [...registry.values()].map(info => ({ ...info })) };
};
