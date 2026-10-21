window.RoomTerminalWorkspace = ({ container, onError }) => {
  const U = window.RoomUI;
  const sessions = new Map();
  let active = null, cwd = '', providers = [], creating = false;
  const header = U.node('header', 'terminal-heading');
  header.append(U.node('h1', '', 'CLI 터미널'), U.node('p', 'ui-hint', '각 CLI의 원본 화면을 직접 조작합니다. 페이지를 이동해도 실행은 유지됩니다.'));
  const toolbar = U.node('div', 'terminal-toolbar');
  const provider = U.node('select', 'ui-input'); provider.setAttribute('aria-label', '실행할 CLI');
  const project = U.button({ text: '프로젝트 선택', icon: 'folder', variant: 'outline', onClick: async () => {
    try { const selected = await window.room.chooseProject(); if (selected) { cwd = selected; path.textContent = selected; path.title = selected; } }
    catch (error) { onError(error); }
  } });
  const start = U.button({ text: '터미널 열기', icon: 'add', variant: 'primary', onClick: () => create(provider.value) });
  const path = U.node('span', 'terminal-path', '작업 폴더를 선택해주세요');
  toolbar.append(provider, project, start, path);
  const tabs = U.node('div', 'terminal-tabs'); tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', '실행 세션');
  const stage = U.node('div', 'terminal-stage');
  const empty = U.node('div', 'terminal-empty'); empty.append(U.icon('terminal'), U.node('h2', '', '도구를 골라 작업을 시작하세요'), U.node('p', '', 'Codex, Claude, Gemini 또는 셸을 같은 공간에서 실행할 수 있습니다.'));
  stage.append(empty);
  const status = U.node('p', 'ui-hint terminal-status', 'CLI의 로그인·권한 확인은 해당 CLI 화면에서 직접 진행합니다.'); status.setAttribute('role', 'status');
  container.append(header, toolbar, tabs, stage, status);
  async function loadProviders() {
    const registry = await window.room.agents('list');
    providers = registry.agents.filter(agent => agent.installed && agent.enabled);
    const previous = provider.value;
    provider.replaceChildren(...providers.map(agent => { const option = U.node('option', '', agent.name); option.value = agent.id; return option; }));
    const shell = U.node('option', '', '셸 · Git Bash / PowerShell'); shell.value = 'shell'; provider.append(shell);
    provider.value = [...provider.options].some(option => option.value === previous) ? previous : providers.some(agent => agent.id === registry.defaultProvider) ? registry.defaultProvider : 'shell';
  }
  function fit(entry) {
    if (!entry || entry.info.exited || container.hidden && !entry.inSheet || entry.panel.hidden || !entry.ready) return;
    entry.fit.fit();
    const cols = Math.min(500, Math.max(2, entry.terminal.cols)), rows = Math.min(300, Math.max(1, entry.terminal.rows));
    if (entry.cols === cols && entry.rows === rows) return;
    entry.cols = cols; entry.rows = rows;
    window.room.terminal('resize', { id: entry.info.id, cols, rows }).catch(onError);
  }
  function select(id) {
    active = id;
    for (const entry of sessions.values()) {
      const selected = entry.info.id === id;
      entry.panel.hidden = !selected; entry.tab.setAttribute('aria-selected', String(selected)); entry.tab.tabIndex = selected ? 0 : -1;
    }
    const entry = sessions.get(id);
    status.textContent = entry ? entry.info.name + ' · ' + entry.info.cwd + (entry.info.exited ? ' · 종료 (' + entry.info.exitCode + ')' : ' · 실행 중') : '열린 세션이 없습니다.';
    requestAnimationFrame(() => { fit(entry); entry?.terminal.focus(); });
  }
  function data(entry, event) {
    if (!entry.ready) { entry.queue.push(event); return; }
    if (event.sequence <= entry.sequence) return;
    entry.sequence = event.sequence;
    entry.terminal.write(event.data, () => { window.room.terminal('ack', { id: entry.info.id, sequence: event.sequence }).catch(() => {}); });
  }
  async function attach(info) {
    if (sessions.has(info.id)) { select(info.id); return; }
    const panel = U.node('div', 'terminal-surface'); panel.id = 'terminal-panel-' + info.id; panel.setAttribute('role', 'tabpanel');
    const terminal = new Terminal({ cols: info.cols, rows: info.rows, cursorBlink: true, scrollback: 5000, fontFamily: 'Consolas, "Cascadia Mono", monospace', fontSize: 14, lineHeight: 1.2, theme: { background: '#181818', foreground: '#e4e4e4', cursor: '#f0d7b5', selectionBackground: '#6a554980' } });
    const fitAddon = new FitAddon.FitAddon(); terminal.loadAddon(fitAddon);
    const tab = U.node('button', 'terminal-tab', info.name); tab.type = 'button'; tab.id = 'terminal-tab-' + info.id; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('aria-labelledby', tab.id);
    const close = U.button({ icon: 'close', size: 'icon', variant: 'ghost', label: info.name + ' 세션 닫기', onClick: async () => {
      const content = U.node('p', 'ui-hint', '실행 중인 CLI와 작업이 종료됩니다. 화면만 닫으려면 다른 페이지로 이동하세요.');
      const confirm = U.modal({ title: '터미널 세션을 종료할까요?', content, footer: U.layout({ children: [U.button({ text: '취소', onClick: () => confirm.close() }), U.button({ text: '세션 종료', variant: 'danger', onClick: async () => {
        try { await window.room.terminal('close', { id: info.id }); entry.observer.disconnect(); entry.terminal.dispose(); entry.group.remove(); panel.remove(); sessions.delete(info.id); empty.hidden = sessions.size > 0; if (active === info.id) select(sessions.keys().next().value); document.dispatchEvent(new Event('room:terminal-list')); confirm.close(); }
        catch (error) { onError(error); }
      } })] }) }); confirm.open();
    } });
    const group = U.node('div', 'terminal-tab-group'); group.append(tab, close); tabs.append(group); stage.append(panel); empty.hidden = true;
    const entry = { info, terminal, fit: fitAddon, panel, tab, group, ready: false, queue: [], sequence: 0 };
    sessions.set(info.id, entry);
    entry.observer = new ResizeObserver(() => fit(entry)); entry.observer.observe(panel);
    terminal.open(panel);
    panel.addEventListener('focusin', () => window.room.terminalFocus(true));
    panel.addEventListener('focusout', () => { queueMicrotask(() => window.room.terminalFocus(!!document.activeElement?.closest('.terminal-surface'))); });
    terminal.onData(value => { if (entry.ready && !entry.info.exited) window.room.terminal('write', { id: info.id, data: value }).catch(onError); });
    terminal.onBinary(value => { if (entry.ready && !entry.info.exited) window.room.terminal('write', { id: info.id, data: value, binary: true }).catch(onError); });
    tab.onclick = () => select(info.id);
    tab.onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); const ids = [...sessions.keys()], index = ids.indexOf(info.id);
      select(ids[event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length]);
    };
    try {
      const snapshot = await window.room.terminal('attach', { id: info.id });
      entry.info = snapshot; entry.sequence = snapshot.sequence;
      await new Promise(resolve => terminal.write(snapshot.snapshot, resolve));
      await window.room.terminal('ack', { id: info.id, sequence: snapshot.sequence });
      entry.ready = true; for (const event of entry.queue) data(entry, event); entry.queue = [];
      select(info.id);
      document.dispatchEvent(new Event('room:terminal-list'));
    } catch (error) { status.textContent = error.message; onError(error); }
  }
  async function create(id) {
    if (creating) return;
    creating = true; start.disabled = true;
    try {
      if (!cwd) { const selected = await window.room.chooseProject(); if (!selected) return; cwd = selected; path.textContent = cwd; path.title = cwd; }
      const info = await window.room.terminal('create', { provider: id, cwd }); await attach(info);
    } catch (error) { onError(error); }
    finally { creating = false; start.disabled = false; }
  }
  window.room.subscribeTerminal(event => {
    if (event.type === 'created') { attach(event).catch(onError); return; }
    if (event.type === 'disconnected') { for (const entry of sessions.values()) entry.info.exited = true; status.textContent = '터미널 호스트가 종료되었습니다. 앱을 다시 실행해주세요.'; document.dispatchEvent(new Event('room:terminal-list')); return; }
    const entry = sessions.get(event.id); if (!entry) return;
    if (event.type === 'data') data(entry, event);
    if (event.type === 'exit') { entry.info.exited = true; entry.info.exitCode = event.exitCode; entry.tab.textContent = entry.info.name + ' · 종료'; if (active === event.id) select(event.id); document.dispatchEvent(new Event('room:terminal-list')); }
  });
  const resize = new ResizeObserver(() => fit(sessions.get(active))); resize.observe(stage);
  container.addEventListener('focusin', event => { window.room.terminalFocus(!!event.target.closest('.terminal-surface')); });
  container.addEventListener('focusout', () => { queueMicrotask(() => window.room.terminalFocus(!!document.activeElement?.closest('.terminal-surface'))); });
  async function show({ provider: id, projectRoot } = {}) {
    try {
      await loadProviders();
      if (projectRoot && !cwd) { cwd = projectRoot; path.textContent = cwd; path.title = cwd; }
      if (id) { provider.value = id; const existing = [...sessions.values()].find(entry => entry.info.provider === id && !entry.info.exited); if (existing) select(existing.info.id); else await create(id); }
      else if (active) select(active);
    } catch (error) { onError(error); }
  }
  window.room.terminal('list').then(async list => { for (const info of list) await attach(info); }).catch(onError);
  async function openSheet(id) {
    if (!sessions.has(id)) {
      const list=await window.room.terminal('list');const info=list.find(session=>session.id===id);
      if(!info)throw new Error('워커 원본 터미널 세션을 찾을 수 없습니다.');await attach(info);
    }
    const entry = sessions.get(id); if (!entry || entry.inSheet) return;
    entry.inSheet = true; entry.panel.hidden = false;
    const content = U.node('div', 'terminal-sheet-content'); content.append(entry.panel);
    const sheet = U.bottomSheet({ title: entry.info.name + ' · CLI', size: 'lg', content, onClose: () => { entry.inSheet = false; stage.append(entry.panel); entry.panel.hidden = active !== id; fit(entry); } });
    sheet.open(); select(id); requestAnimationFrame(() => { fit(entry); entry.terminal.focus(); });
  }
  return { show, openSheet, sessions: () => [...sessions.values()].map(entry => ({ ...entry.info })) };
};
