const $ = id => document.getElementById(id);
const state = { runs: new Map(), selected: null, root: '', connection: {}, defaultProvider: 'codex', agents: [], agentsReady: false };
const labels = { planning: '계획 중', pending: '대기', starting: '준비 중', running: '작업 중', waiting: '응답 대기', completed: '완료', failed: '실패', stopped: '중단', blocked: '차단' };
let cliConnection;
let agentManagement;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function toast(error) {
  window.RoomUI.toast({ title: error.message || String(error), variant: error instanceof Error ? 'error' : 'info', duration: 12000 });
}

async function request(method, params = {}) {
  return window.room.request(method, params);
}

async function action(button, work) {
  button.disabled = true;
  try { return await work(); } catch (error) { toast(error); }
  finally { button.disabled = false; }
}

function connection(raw) {
  const value = { ...raw, account: raw.connected ? raw.account : null,
    models: raw.connected && (raw.account || raw.requiresAuth === false) ? raw.models || [] : [] };
  state.connection = value;
  const previous = $('model').value;
  $('model').replaceChildren(element('option', '', 'CLI 기본 모델'));
  $('model').firstChild.value = '';
  for (const model of value.models || []) {
    const option = element('option', '', model.name || model.id);
    option.value = model.id;
    $('model').append(option);
  }
  $('model').value = [...$('model').options].some(option => option.value === previous) ? previous : '';
  $('model').disabled = !value.connected || !value.models?.length;
  cliConnection?.update(value);
  agentManagement?.render();
}

function history() {
  if (!state.runs.size) return;
  const items = [...state.runs.values()].sort((a, b) => b.createdAt - a.createdAt);
  $('history').replaceChildren(...items.map(run => {
    const button = element('button', 'history-item' + (run.id === state.selected ? ' active' : ''));
    const time = new Date(run.createdAt * 1000).toLocaleTimeString('ko', { hour: '2-digit', minute: '2-digit' });
    button.append(element('span', '', run.prompt), element('small', '', (run.demo ? 'DEMO · ' : '') + (labels[run.status] || run.status) + ' · ' + time));
    button.onclick = () => { showPage('workspace'); state.selected = run.id; render(); };
    return button;
  }));
}

function render() {
  history();
  cliConnection?.render();
  agentManagement?.render();
  const run = state.runs.get(state.selected);
  if (!run) {
    $('run-status').dataset.status = 'pending';
    $('run-title').textContent = '에이전트를 기다리고 있어요.';
    $('run-status').textContent = '대기'; $('stop').hidden = true; $('approval-panel').hidden = true;
    const empty = element('div', 'empty-room');
    empty.append(element('span', 'empty-mark', '⌑'), element('h3', '', '비어 있는 방에 가능성이 모입니다.'), element('p', '', 'CLI를 연결하거나 데모를 켜고 첫 작업을 시작하세요.'));
    $('agents').replaceChildren(empty);
    $('messages').replaceChildren(element('p', 'muted', '에이전트들이 주고받는 메시지가 여기에 남습니다.'));
    $('result').textContent = '아직 결과가 없습니다. 완료된 작업과 확인한 내용을 여기에 정리합니다.';
    return;
  }
  const active = !['completed', 'failed', 'stopped'].includes(run.status);
  $('run-status').dataset.status = run.status;
  $('run-title').textContent = run.demo ? '작업실을 둘러보는 중입니다.' : (run.status === 'planning' ? '코디네이터가 작업을 살펴보고 있어요.' : (active ? '각자의 자리에서 함께 일하는 중.' : '이번 작업의 기록입니다.'));
  $('run-status').textContent = (run.demo ? 'DEMO · ' : '') + (labels[run.status] || run.status);
  $('stop').hidden = !active;
  $('agents').replaceChildren();
  const workers = run.workers.length ? run.workers : [{ id: 'coordinator', role: '코디네이터', status: run.status, output: run.error || '요청과 프로젝트를 읽고 필요한 역할을 나누고 있습니다.' }];
  for (const [index, worker] of workers.entries()) {
    $('agents').append(window.RoomComponents.agentCard(worker, index, labels));
  }
  const target = $('message-target').value;
  const options = [element('option', '', '코디네이터'), ...run.workers.map(w => { const o = element('option', '', w.role); o.value = w.id; return o; })];
  options[0].value = 'coordinator'; $('message-target').replaceChildren(...options);
  if (options.some(o => o.value === target)) $('message-target').value = target;
  const scrolled = $('messages').scrollHeight - $('messages').scrollTop - $('messages').clientHeight < 50;
  $('messages').replaceChildren(...run.messages.map(message => {
    const node = element('div', 'message');
    node.append(element('div', 'message-meta', message.from + ' → ' + message.to + ' · ' + message.kind), element('div', 'message-body', message.body));
    return node;
  }));
  if (scrolled) $('messages').scrollTop = $('messages').scrollHeight;
  $('result').textContent = run.summary || run.error || '작업을 진행하고 있습니다. 최종 확인이 끝나면 결과를 정리합니다.';
  const pending = run.approvals.filter(a => a.status === 'pending');
  const key = run.id + ':' + pending.map(a => a.id).join(',');
  if ($('approval-panel').dataset.pending !== key) {
    $('approval-panel').replaceChildren(); $('approval-panel').dataset.pending = key;
    for (const approval of pending) renderApproval(run, approval);
  }
  $('approval-panel').hidden = !pending.length;
}

function renderApproval(run, approval) {
  const container = element('div');
  container.append(element('h3', '', approval.workerId + ' · 사용자 응답이 필요합니다'));
  if (approval.method === 'item/tool/requestUserInput') {
    const fields = [];
    for (const question of approval.params.questions || []) {
      container.append(element('label', '', question.question));
      const field = element('input', 'question-input');
      field.placeholder = (question.options || []).map(o => o.label).join(' / ') || '답변을 입력하세요';
      field.dataset.question = question.id; fields.push(field); container.append(field);
    }
    const button = element('button', 'primary', '답변 보내기');
    button.onclick = () => action(button, () => request('approval.resolve', { runId: run.id, approvalId: approval.id, answers: Object.fromEntries(fields.map(f => [f.dataset.question, f.value])) }));
    container.append(button);
  } else {
    container.append(element('pre', '', approval.params.command || approval.params.reason || JSON.stringify(approval.params, null, 2)));
    for (const [decision, text] of [['accept', '이번 한 번 허용'], ['decline', '거절']]) {
      const button = element('button', decision === 'accept' ? 'primary' : 'secondary', text);
      button.onclick = () => action(button, () => request('approval.resolve', { runId: run.id, approvalId: approval.id, decision }));
      container.append(button);
    }
  }
  $('approval-panel').append(container);
}

function showPage(page) {
  document.querySelectorAll('main [popover]:popover-open').forEach(popup => popup.hidePopover());
  document.title = page === 'workspace' ? 'empty-room' : (page === 'settings' ? '설정' : '공통 컴포넌트') + ' · empty-room';
  for (const name of ['workspace', 'components', 'settings']) {
    const id = name + '-link', active = name === page;
    $(name + '-view').hidden = !active;
    $(id).classList.toggle('active', active);
    if (active) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
}

function showSettings(section = 'agents') {
  showPage('settings');
  $('connection-panel').hidden = section !== 'agents';
  $('settings-appearance-panel').hidden = section !== 'appearance';
  for (const name of ['agents', 'appearance']) {
    const button = $('settings-' + name + '-link');
    button.classList.toggle('active', name === section);
    if (name === section) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}

function syncWindowAppearance() {
  const colors = getComputedStyle(document.documentElement);
  const backdrops = [...document.querySelectorAll('.ui-modal[open]')].map(dialog => getComputedStyle(dialog, '::backdrop').backgroundColor);
  const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
  const context = canvas.getContext('2d');
  function composite(base) {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = base; context.fillRect(0, 0, 1, 1);
    for (const backdrop of backdrops) { context.fillStyle = backdrop; context.fillRect(0, 0, 1, 1); }
    return '#' + [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(channel => channel.toString(16).padStart(2, '0')).join('');
  }
  window.room.appearance({ background: composite(colors.getPropertyValue('--bg').trim()), foreground: composite(colors.getPropertyValue('--text').trim()) }).catch(toast);
}

document.addEventListener('room:modal-change', syncWindowAppearance);

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark';
  const label = dark ? '라이트 모드로 전환' : '다크 모드로 전환';
  $('theme-toggle').setAttribute('aria-label', label);
  $('theme-toggle').title = label;
  $('theme-label').textContent = dark ? '다크 모드' : '라이트 모드';
  $('theme-dark-mode').toggleAttribute('hidden', !dark);
  $('theme-light-mode').toggleAttribute('hidden', dark);
  document.querySelectorAll('[data-settings-theme]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.settingsTheme === theme)));
  try { localStorage.setItem('empty-room-theme', theme); } catch {}
  syncWindowAppearance();
}

$('theme-toggle').onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
applyTheme(document.documentElement.dataset.theme);
document.querySelector('.glow').addEventListener('animationend', () => {
  document.documentElement.classList.add('lamp-lit');
}, { once: true });
window.RoomShowcase($('components-view'));
$('workspace-link').onclick = () => showPage('workspace');
$('components-link').onclick = () => showPage('components');
$('settings-link').onclick = () => showSettings();
$('connection-toggle').onclick = () => showSettings();
$('settings-agents-link').onclick = () => showSettings('agents');
$('settings-appearance-link').onclick = () => showSettings('appearance');
document.querySelectorAll('[data-settings-theme]').forEach(button => { button.onclick = () => applyTheme(button.dataset.settingsTheme); });
const advanced = $('cli-advanced');
const advancedContent = document.createDocumentFragment();
for (const child of [...advanced.childNodes]) if (child.nodeName !== 'SUMMARY') advancedContent.append(child);
const advancedDisclosure = window.RoomUI.disclosure({ title: '실행 파일 경로 직접 지정', content: advancedContent });
advancedDisclosure.element.id = 'cli-advanced';
advanced.replaceWith(advancedDisclosure.element);
cliConnection = window.RoomCliConnection({ request, onConnection: connection, hasActiveRun: () => [...state.runs.values()].some(run => !['completed', 'failed', 'stopped'].includes(run.status)) });
let connectionModal;
function openConnectionSettings() {
  if (connectionModal) return;
  const content = $('cli-runtime');
  const home = content.parentElement;
  content.hidden = false;
  connectionModal = window.RoomUI.modal({ title: 'Codex 연결 설정', content,
    onClose: () => { content.hidden = true; home.append(content); connectionModal = null; }
  });
  connectionModal.open();
}
agentManagement = window.RoomAgentManagement({ container: $('agent-management'), hasActiveRun: () => [...state.runs.values()].some(run => !['completed', 'failed', 'stopped'].includes(run.status)),
  getConnection: () => state.connection,
  onChange: snapshot => { state.defaultProvider = snapshot.defaultProvider; state.agents = snapshot.agents; state.agentsReady = true; },
  onConnect: openConnectionSettings
});
$('choose-project').onclick = () => action($('choose-project'), async () => { const root = await window.room.chooseProject(); if (root) { state.root = root; $('project-path').textContent = root; } });
$('start').onclick = () => action($('start'), async () => {
  if (!$('demo').checked && !state.agentsReady) {
    showSettings();
    toast('에이전트 설정을 먼저 불러와주세요. 연결 설정에서 새로고침할 수 있습니다.');
    return;
  }
  if (!$('demo').checked && state.defaultProvider !== 'codex') {
    const agent = state.agents.find(agent => agent.id === state.defaultProvider);
    showSettings();
    $('agent-management').scrollIntoView({ block: 'start' });
    toast((agent?.name || '선택한 에이전트') + '는 등록되어 있지만 구조화 실행 어댑터가 아직 없습니다. 실행 가능한 에이전트를 기본값으로 선택해주세요.');
    return;
  }
  if (!$('demo').checked && (!state.connection.connected || !state.connection.account && state.connection.requiresAuth !== false || !state.connection.models?.length)) {
    showSettings();
    $('connection-panel').scrollIntoView({ block: 'start' });
    openConnectionSettings();
    toast('CLI 연결과 계정·모델 확인을 먼저 완료해주세요.');
    return;
  }
  const run = await request('run.start', { projectRoot: state.root, prompt: $('prompt').value, demo: $('demo').checked,
    allowWrite: $('allow-write').checked, maxWorkers: Number($('max-workers').value), model: $('model').value,
    clientOperationId: crypto.randomUUID() });
  const current = state.runs.get(run.id);
  if (!current || current.sequence <= run.sequence) state.runs.set(run.id, run);
  state.selected = run.id; render();
});
$('stop').onclick = () => action($('stop'), () => request('run.stop', { runId: state.selected }));
$('new-run').onclick = () => { showPage('workspace'); state.selected = null; $('prompt').value = ''; $('prompt').focus(); render(); };
$('message-form').onsubmit = event => {
  event.preventDefault();
  action(event.submitter, async () => { await request('run.message', { runId: state.selected, target: $('message-target').value, body: $('message-body').value }); $('message-body').value = ''; });
};

window.room.subscribe(event => {
  if (event.type === 'run.updated') {
    const current = state.runs.get(event.run.id);
    if (!current || current.sequence <= event.run.sequence) state.runs.set(event.run.id, event.run);
    render();
  } else if (event.type === 'connection.updated') connection(event.connection);
  else if (event.type === 'account.changed') cliConnection.accountChanged(event.success);
  else if (event.type === 'runtime.disconnected') { $('backend-dot').classList.remove('online'); $('backend-state').textContent = '연결 종료'; connection({ connected: false, account: null, models: [] }); cliConnection.disconnected(event.message); }
  else if (event.type === 'output.delta' && state.selected === event.runId) {
    const run = state.runs.get(event.runId);
    const worker = run?.workers.find(w => w.id === event.workerId);
    if (worker) {
      worker.output = (worker.output + event.delta).slice(-80000);
      const card = [...$('agents').children].find(node => node.dataset.worker === worker.id);
      if (card) { const output = card.querySelector('.agent-output'); output.textContent = worker.output; output.scrollTop = output.scrollHeight; }
    }
  }
});

window.room.bootstrap().then(value => {
  $('backend-dot').classList.add('online'); $('backend-state').textContent = '작업실 준비됨';
  state.root = value.settings.projectRoot || '';
  if (state.root) $('project-path').textContent = state.root;
  $('max-workers').value = value.settings.maxWorkers || 2;
  for (const run of value.runs) state.runs.set(run.id, run);
  connection(value.connection);
  cliConnection.bootstrap(value.settings.executable, value.detectedCli, value.connection);
  agentManagement.load();
  if (value.settings.model) $('model').value = value.settings.model;
  render();
}).catch(error => { $('backend-state').textContent = '준비 실패'; cliConnection.disconnected(error.message); });
