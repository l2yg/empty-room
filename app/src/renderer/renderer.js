const $ = id => document.getElementById(id);
const state = { runs: new Map(), selected: null, root: '', connection: {}, defaultProvider: 'codex', agents: [], agentsReady: false };
const labels = { planning: '계획 중', pending: '대기', starting: '준비 중', running: '작업 중', waiting: '응답 대기', completed: '완료', failed: '실패', stopped: '중단', blocked: '차단' };
let cliConnection;
let agentManagement;
let terminalWorkspace;
let workspace;
let messageQueue;
let workerSetup;
let homeModelPicker, roomModelPicker;
let coordinatorEffort = null;
let coordinatorModel = '';
let pageTransition = 0;
let pageAnimation;
let homeInput, roomInput;
let sendingOpinion = false;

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
  if (value.defaultProvider) state.defaultProvider = value.defaultProvider;
  const previous = coordinatorModel || $('model').value;
  $('model').replaceChildren(element('option', '', 'CLI 기본 모델'));
  $('model').firstChild.value = '';
  for (const model of value.models || []) {
    const option = element('option', '', model.name || model.id);
    option.value = model.id;
    $('model').append(option);
  }
  $('model').value = [...$('model').options].some(option => option.value === previous) ? previous : '';
  if (!$('model').value) $('model').value = value.models?.find(model=>model.provider===state.defaultProvider&&model.default)?.id || value.models?.find(model=>model.provider===state.defaultProvider)?.id || '';
  $('model').disabled = !value.connected || !value.models?.length;
  const selectedModel = value.models?.find(model => model.id === $('model').value) || value.models?.find(model => model.default) || value.models?.[0];
  if (selectedModel && !(selectedModel.efforts || []).some(item => item.reasoningEffort === coordinatorEffort)) coordinatorEffort = selectedModel.defaultEffort || null;
  cliConnection?.update(value);
  agentManagement?.render();
  workerSetup?.render();
  homeModelPicker?.update();roomModelPicker?.update();
}

function history() {
  if (!state.runs.size) return;
  const items = [...state.runs.values()].sort((a, b) => b.createdAt - a.createdAt);
  $('history').replaceChildren(...items.map(run => {
    const button = element('button', 'history-item' + (run.id === state.selected ? ' active' : ''));
    const time = new Date(run.createdAt * 1000).toLocaleTimeString('ko', { hour: '2-digit', minute: '2-digit' });
    button.append(element('span', '', run.prompt), element('small', '', (run.demo ? 'DEMO · ' : '') + (labels[run.status] || run.status) + ' · ' + time));
    button.onclick = () => { state.selected = run.id; render(); showPage('workspace'); };
    return button;
  }));
}

function render() {
  roomModelPicker?.update();
  history();
  cliConnection?.render();
  agentManagement?.render();
  const run = state.runs.get(state.selected);
  messageQueue?.update(run);
  if (!run) {
    $('approval-panel').hidden = true;
    workspace?.render(null);
    return;
  }
  $('result').textContent = run.summary || run.error || '작업을 진행하고 있습니다. 최종 확인이 끝나면 결과를 정리합니다.';
  const pending = run.approvals.filter(a => a.status === 'pending');
  const key = run.id + ':' + pending.map(a => a.id).join(',');
  if ($('approval-panel').dataset.pending !== key) {
    $('approval-panel').replaceChildren(); $('approval-panel').dataset.pending = key;
    for (const approval of pending) renderApproval(run, approval);
  }
  $('approval-panel').hidden = !pending.length;
  workspace?.render(run);
  if (sendingOpinion) $('message-send').disabled = true;
}

function renderApproval(run, approval) {
  const U = window.RoomUI;
  const container = element('div');
  container.append(element('h3', '', approval.workerId + ' · 사용자 응답이 필요합니다'));
  if (approval.method === 'item/tool/requestUserInput') {
    const fields = [];
    for (const question of approval.params.questions || []) {
      const field = U.input();
      field.placeholder = (question.options || []).map(o => o.label).join(' / ') || '답변을 입력하세요';
      field.dataset.question = question.id; fields.push(field); container.append(U.field({ label: question.question, control: field }));
    }
    const button = U.button({ text: '답변 보내기', variant: 'primary' });
    button.onclick = () => action(button, () => request('approval.resolve', { runId: run.id, approvalId: approval.id, answers: Object.fromEntries(fields.map(f => [f.dataset.question, f.value])) }));
    container.append(button);
  } else {
    container.append(element('pre', '', approval.params.command || approval.params.reason || JSON.stringify(approval.params, null, 2)));
    for (const [decision, text] of [['accept', '이번 한 번 허용'], ['decline', '거절']]) {
      const button = U.button({ text, variant: decision === 'accept' ? 'primary' : 'outline' });
      button.onclick = () => action(button, () => request('approval.resolve', { runId: run.id, approvalId: approval.id, decision }));
      container.append(button);
    }
  }
  $('approval-panel').append(container);
}

async function showPage(page, terminalOptions = {}) {
  const transition = ++pageTransition;
  pageAnimation?.cancel();
  const previous = document.querySelector('main > section:not([hidden])');
  const animate = previous?.id !== page + '-view' && (page === 'workers' || previous?.id === 'workers-view') && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  async function move(view, frames, duration) {
    view.style.willChange = 'transform, opacity';
    const animation = view.animate(frames, { duration, easing: 'ease-out', fill: 'forwards' });
    pageAnimation = animation;
    try { await animation.finished; } catch {}
    animation.cancel(); view.style.willChange = '';
    if (pageAnimation === animation) pageAnimation = null;
  }
  if (animate && previous) {
    await move(previous, [{ opacity: 1, transform: 'translate3d(0,0,0)' }, { opacity: 0, transform: 'translate3d(0,-16px,0)' }], 120);
    if (transition !== pageTransition) return;
  }
  document.querySelectorAll('main [popover]:popover-open').forEach(popup => popup.hidePopover());
  const titles = { home: '메인', workers: '워커 설정', workspace: '작업실', components: '공통 컴포넌트', samples: '페이지 샘플', settings: '설정', terminal: 'CLI 터미널' };
  document.title = titles[page] + ' · empty-room';
  for (const name of ['home', 'workspace', 'components', 'samples', 'settings', 'terminal']) {
    const id = name + '-link', active = name === page || name === 'home' && page === 'workers';
    $(name + '-view').hidden = name !== page;
    $(id).classList.toggle('active', active);
    if (active) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  $('workers-view').hidden = page !== 'workers';
  window.scrollTo(0, 0);
  if (page === 'terminal') terminalWorkspace?.show({ projectRoot: state.root, ...terminalOptions });
  if (animate) await move($(page + '-view'), [{ opacity: 0, transform: 'translate3d(0,12px,0)' }, { opacity: 1, transform: 'translate3d(0,0,0)' }], 160);
}

function openTerminal(provider) {
  showPage('terminal', { provider });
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
const samplesLink = element('button', 'page-link');
samplesLink.id = 'samples-link';
const samplesIcon = element('span', 'ui-icon ui-icon-content_copy');
samplesIcon.setAttribute('aria-hidden', 'true');
samplesLink.append(samplesIcon, document.createTextNode('페이지 샘플'));
$('settings-link').before(samplesLink);
samplesLink.onclick = () => showPage('samples');
const terminalLink = element('button', 'page-link'); terminalLink.id = 'terminal-link';
const terminalIcon = element('span', 'ui-icon ui-icon-terminal'); terminalIcon.setAttribute('aria-hidden', 'true');
terminalLink.append(terminalIcon, document.createTextNode('CLI 터미널')); $('settings-link').before(terminalLink);
terminalLink.onclick = () => showPage('terminal');
terminalWorkspace = window.RoomTerminalWorkspace({ container: $('terminal-view'), onError: toast });
const homeComposer = document.querySelector('#home-view .composer');
homeInput = window.RoomUI.chatInput({ textarea: $('prompt'), submit: $('start'), header: homeComposer.querySelector('.project-row'), controls: $('home-settings-trigger'), label: '에이전트에게 맡길 작업' });
homeComposer.replaceWith(homeInput.element);
roomInput = window.RoomUI.chatInput({ element: $('message-form'), textarea: $('message-body'), submit: $('message-send'), status: $('message-delivery'), label: '코디네이터에게 메시지', maxLength: 16000 });
workspace = window.RoomWorkspace({ getRun: () => state.runs.get(state.selected), terminals: terminalWorkspace, labels, input: roomInput });
$('workspace-view').querySelector('.room-header-actions').append($('room-chat-actions'));
messageQueue = window.RoomMessageQueue({ input: roomInput, getRun: () => state.runs.get(state.selected), onError: toast, send: async item => {
  const message = await request('run.message', { runId: item.runId, target: 'coordinator', body: item.text, attachments: item.attachments.map(attachment => attachment.id), clientOperationId: item.id });
  if (state.selected === item.runId) $('message-delivery').textContent = message.delivery === 'continued' ? '같은 작업실에서 대화를 이어갑니다.' : message.delivery === 'steered' ? '진행 중인 턴에 전달했습니다.' : '코디네이터 수신함에 접수했습니다.';
  return message;
} });
workspace.render(null);
workerSetup = window.RoomWorkerSetup({ getState: () => state, getCoordinator: () => ({model:$('model').value,effort:coordinatorEffort}), request, navigate: page => showPage(page), openTerminal, showSettings, onError: toast });
$('model').closest('label').hidden = true;
homeModelPicker = window.RoomModelPicker({title:'프로바이더 · 모델 선택',compact:true,getProviders:()=>state.agents.filter(agent=>agent.installed&&agent.enabled&&agent.orchestration&&state.connection.providers?.some(provider=>provider.id===agent.id)).map(agent=>({id:agent.id,name:agent.name,models:(state.connection.models||[]).filter(model=>model.provider===agent.id)})),getProvider:()=>state.agents.find(agent=>agent.id===state.defaultProvider)?.name||state.defaultProvider,getModels:()=>(state.connection.models||[]).filter(model=>model.provider===state.defaultProvider),getValue:()=>({model:$('model').value,effort:coordinatorEffort}),onError:toast,onChange:async value=>{
  if(value.provider&&value.provider!==state.defaultProvider) {
    const snapshot=await window.room.agents('save',{id:value.provider,setDefault:true});state.defaultProvider=snapshot.defaultProvider;state.agents=snapshot.agents;
  }
  localStorage.setItem('empty-room.coordinator-model',JSON.stringify({model:value.model,effort:value.effort}));
  $('model').value=value.model;coordinatorModel=value.model;coordinatorEffort=value.effort;workerSetup.render();
}});
$('home-settings-trigger').append(homeModelPicker.element);
homeInput.element.querySelector('.ui-chat-footer').insertBefore($('home-settings-trigger'),$('start'));
roomModelPicker = window.RoomModelPicker({title:'코디네이터 모델',compact:true,getModels:()=>(state.connection.models||[]).filter(model=>model.provider===state.runs.get(state.selected)?.provider),getValue:()=>state.runs.get(state.selected)||{},onError:toast,onChange:async value=>{
  const run=state.runs.get(state.selected);if(!run)throw new Error('작업실을 선택해주세요.');
  const updated=await request('run.configure',{runId:run.id,...value});
  const current=state.runs.get(updated.id);if(!current||current.sequence<=updated.sequence)state.runs.set(updated.id,updated);render();
}});
roomInput.element.querySelector('.ui-chat-footer').insertBefore(roomModelPicker.element, $('message-send'));
$('home-link').onclick = () => showPage('home');
$('room-start-new').onclick = () => showPage('home');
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
  onChange: snapshot => { state.defaultProvider = snapshot.defaultProvider; state.agents = snapshot.agents; state.agentsReady = true; workerSetup.render(); homeModelPicker.update(); },
  onConnect: openConnectionSettings,
  onTerminal: openTerminal
});
function renderProject() {
  const root=state.root;
  $('project-path').textContent=root||'작업할 폴더를 선택해주세요';
  $('choose-project').title=root||'작업할 프로젝트 폴더 선택';
  $('choose-project').setAttribute('aria-label',root?'프로젝트 폴더 변경: '+root:'작업할 프로젝트 폴더 선택');
}
$('choose-project').onclick = () => action($('choose-project'), async () => { const root = await window.room.chooseProject(); if (root) { state.root = root; renderProject(); } });
$('start').onclick = async () => {
  homeInput.setBusy(true);
  try { await action($('start'), async () => {
  if (!state.root) { toast('프로젝트 폴더를 먼저 선택해주세요.'); return; }
  if (!$('prompt').value.trim() && !homeInput.getDraft().attachments.length) { $('prompt').focus(); toast('작업 목표 또는 첨부를 입력해주세요.'); return; }
  if (!$('demo').checked && !state.agentsReady) {
    showSettings();
    toast('에이전트 설정을 먼저 불러와주세요. 연결 설정에서 새로고침할 수 있습니다.');
    return;
  }
  if (!$('demo').checked && !state.agents.some(agent=>agent.id===state.defaultProvider&&agent.installed&&agent.enabled&&agent.orchestration)) {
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
  if (!$('demo').checked) workerSetup.validate();
  const payload = await homeInput.snapshot();
  const run = await request('run.start', { projectRoot: state.root, prompt: payload.text, attachments: payload.attachments.map(item => item.id), demo: $('demo').checked,
    maxWorkers: Number($('max-workers').value), model: $('model').value, effort: coordinatorEffort, workerConfigs: workerSetup.snapshot(),
    clientOperationId: crypto.randomUUID() });
  const current = state.runs.get(run.id);
  if (!current || current.sequence <= run.sequence) state.runs.set(run.id, run);
  homeInput.clearSubmitted(payload);
  state.selected = run.id; render(); showPage('workspace');
  }); } finally { homeInput.setBusy(false); }
};
$('stop').onclick = () => action($('stop'), () => request('run.stop', { runId: state.selected }));
$('message-form').onsubmit = async event => {
  event.preventDefault();
  if (sendingOpinion) return;
  const runId = state.selected;
  if (!$('message-body').value.trim() && !roomInput.getDraft().attachments.length) return;
  sendingOpinion = true; roomInput.setBusy(true); $('message-delivery').textContent = '코디네이터에게 전달 중…';
  let payload;
  try { payload = await roomInput.snapshot(); } catch (error) { sendingOpinion = false; roomInput.setBusy(false); toast(error); return; }
  try {
    const run = state.runs.get(runId);
    messageQueue.enqueue(runId, payload);
    roomInput.clearSubmitted(payload);
    if (state.selected === runId) $('message-delivery').textContent = '전송 대기에 추가했습니다. 완료 후 순서대로 전달합니다.';
    messageQueue.update(run);
  } catch (error) { toast(error); }
  finally { sendingOpinion = false; roomInput.setBusy(false); render(); }
};

window.room.subscribe(event => {
  if (event.type === 'attachment.error') {toast(new Error(event.message));return;}
  if (event.type === 'attachment.add') {
    const target=[...document.querySelectorAll('.ui-chat-input')].find(input=>input.getClientRects().length&&!input.querySelector('textarea')?.disabled);
    if(target)target.dispatchEvent(new CustomEvent('room:add-attachment',{detail:event.item}));
    else toast('첨부할 채팅 입력창을 먼저 열어주세요.');
    return;
  }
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
    }
  }
});

window.room.bootstrap().then(value => {
  $('backend-dot').classList.add('online'); $('backend-state').textContent = '작업실 준비됨';
  state.root = value.settings.projectRoot || '';
  renderProject();
  for (const run of value.runs) state.runs.set(run.id, run);
  coordinatorModel = value.settings.model || '';
  coordinatorEffort = value.settings.effort || null;
  try {
    const saved=JSON.parse(localStorage.getItem('empty-room.coordinator-model')||'null');
    if(saved&&typeof saved.model==='string') {coordinatorModel=saved.model;coordinatorEffort=typeof saved.effort==='string'?saved.effort:null;}
  } catch(error) {toast(new Error('저장된 모델 설정을 읽지 못했습니다. CLI 기본값을 사용합니다.'));}
  connection(value.connection);
  cliConnection.bootstrap(value.settings.executable, value.detectedCli, value.connection);
  agentManagement.load();
  homeModelPicker.update();workerSetup.render();
  render();
}).catch(error => { $('backend-state').textContent = '준비 실패'; cliConnection.disconnected(error.message); });
