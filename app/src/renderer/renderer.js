const $ = id => document.getElementById(id);
const state = { runs: new Map(), selected: null, page: 'home', root: '', connection: {}, defaultProvider: 'codex', agents: [], agentsReady: false, loading: true, loadError: null, selectingProject: false };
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
let homeInput, roomInput;
let sendingOpinion = false;
let settingsSection = 'agents', navigationIndex = 0, navigationBusy = false;
const navigationEntries = [{ page:'home', selected:null, settings:'agents' }];

function updateNavigation() {
  $('navigation-back').disabled = navigationBusy || navigationIndex === 0;
  $('navigation-forward').disabled = navigationBusy || navigationIndex === navigationEntries.length - 1;
}

async function navigateHistory(delta) {
  const index = navigationIndex + delta;
  if (navigationBusy || index < 0 || index >= navigationEntries.length) return;
  navigationBusy = true; navigationIndex = index; updateNavigation();
  const entry = navigationEntries[index];
  state.selected = entry.selected; settingsSection = entry.settings;
  try { render(); await showPage(entry.page, { record:false }); }
  finally { navigationBusy = false; updateNavigation(); }
}

$('navigation-back').onclick = () => navigateHistory(-1).catch(toast);
$('navigation-forward').onclick = () => navigateHistory(1).catch(toast);
function renderMiniAuto(value) {
  $('mini-auto-toggle').setAttribute('aria-checked',String(value.autoMinimize));
  $('mini-auto-toggle').title='최소화 시 미니 모드 자동 전환 · '+(value.autoMinimize?'켜짐':'꺼짐');
}
window.room.displayMode('settings').then(value=>{renderMiniAuto(value);$('mini-auto-toggle').disabled=false;}).catch(toast);
$('mini-auto-toggle').onclick=()=>action($('mini-auto-toggle'),async()=>{
  const enabled=$('mini-auto-toggle').getAttribute('aria-checked')!=='true';
  renderMiniAuto(await window.room.displayMode('auto-minimize',{enabled}));
});
document.addEventListener('keydown', event => {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
  if (event.defaultPrevented || event.isComposing || event.target.closest?.('.terminal-surface, dialog[open]') || document.querySelector('dialog[open]')) return;
  event.preventDefault(); navigateHistory(event.key === 'ArrowLeft' ? -1 : 1).catch(toast);
});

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

function relativeTime(timestamp, now = Date.now()) {
  const seconds = Math.max(0, Math.floor((now - Number(timestamp) * 1000) / 1000));
  if (!Number.isFinite(seconds)) return '시간 정보 없음';
  if (seconds <= 60) return '방금';
  for (const [duration, label] of [[31536000,'년'],[604800,'주'],[86400,'일'],[3600,'시간']]) {
    if (seconds >= duration) return Math.floor(seconds / duration) + label + ' 전';
  }
  return Math.max(2, Math.floor(seconds / 60)) + '분 전';
}
function refreshHistoryTimes() {
  if (document.visibilityState !== 'visible') return;
  for (const time of document.querySelectorAll('time[data-created-at]')) time.textContent = relativeTime(time.dataset.createdAt);
  history();
}
setInterval(refreshHistoryTimes, 30000);
document.addEventListener('visibilitychange', refreshHistoryTimes);
let historySignature = '';
function history() {
  $('history').setAttribute('aria-busy', String(state.loading));
  const items = [...state.runs.values()].sort((a, b) => b.createdAt - a.createdAt);
  const today = new Date(); today.setHours(0,0,0,0);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate()-1);
  const signature = JSON.stringify([today.getTime(), state.loading, !!state.loadError, state.page === 'workspace' ? state.selected : null, items.map(run => [run.id, run.prompt, run.status, run.demo, run.createdAt])]);
  if (signature === historySignature) return;
  historySignature = signature;
  if (state.loading) { $('history').replaceChildren(window.RoomUI.loading({text:'작업 기록 불러오는 중…',compact:true})); return; }
  if (state.loadError) { $('history').replaceChildren(element('p','empty-history','작업 기록을 불러오지 못했습니다. 다시 시도해주세요.')); return; }
  if (!state.runs.size) { $('history').replaceChildren(element('p','empty-history','아직 작업이 없어요. 새로운 아이디어를 남겨보세요.')); return; }
  const scrollTop = $('history').scrollTop;
  const groups = new Map();
  for (const run of items) {
    const timestamp = Number(run.createdAt)*1000;
    const group = timestamp >= today.getTime() ? '오늘' : timestamp >= yesterday.getTime() ? '어제' : '이전 작업';
    if (!groups.has(group)) {
      const section=element('section','history-group');
      section.setAttribute('aria-label',group+' 작업');
      section.append(element('h3','history-group-title',group));groups.set(group,section);
    }
    const selected = state.page === 'workspace' && run.id === state.selected;
    const button = element('button', 'history-item' + (selected ? ' active' : ''));
    button.type='button'; button.dataset.status=run.status;
    button.title=run.prompt+' · '+(run.demo?'DEMO · ':'')+(labels[run.status]||run.status);
    button.setAttribute('aria-label',button.title);
    if (selected) button.setAttribute('aria-current','page');
    const date = new Date(run.createdAt * 1000);
    const time = element('time','history-clock',relativeTime(run.createdAt)); time.dataset.createdAt = run.createdAt;
    if (Number.isFinite(date.getTime())) { time.dateTime = date.toISOString(); time.title = date.toLocaleString('ko-KR'); }
    const dot=element('span','history-status');dot.setAttribute('aria-hidden','true');
    button.append(dot,element('span', 'history-title', run.prompt),time);
    button.onclick = () => { state.selected = run.id; render(); showPage('workspace'); };
    groups.get(group).append(button);
  }
  $('history').replaceChildren(...groups.values());
  $('history').scrollTop = scrollTop;
}

function render() {
  if(document.documentElement.dataset.miniWorkbench)document.dispatchEvent(new Event('room:render'));
  terminalWorkspace?.setWorkspace(state.page === 'workspace' ? state.selected : null);
  roomModelPicker?.update();
  history();
  cliConnection?.render();
  agentManagement?.render();
  if (state.loading || state.loadError) {
    $('approval-panel').hidden = true; $('room-empty').hidden = true; $('room-layout').hidden = true; return;
  }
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

async function showPage(page, { record = true } = {}) {
  if(window.roomWorkbench&&!window.roomWorkbench.applying) {
    if(page==='settings'){window.roomWorkbench.open('settings');applySettingsSection();return;}
    if(page==='home'){await window.roomWorkbench.newTask();return;}
    if(page==='workspace'){await window.room.workbench('select',{runId:state.selected});window.roomWorkbench.open('chat');}
  }
  document.querySelectorAll('main [popover]:popover-open').forEach(popup => popup.hidePopover());
  const titles = { home: '메인', workspace: '작업실', components: '공통 컴포넌트', settings: '설정' };
  document.title = titles[page] + ' · empty-room';
  state.page = page;
  if (record) {
    const entry = { page, selected:state.selected, settings:settingsSection };
    if (JSON.stringify(navigationEntries[navigationIndex]) !== JSON.stringify(entry)) {
      navigationEntries.splice(navigationIndex + 1); navigationEntries.push(entry); navigationIndex++;
    }
    updateNavigation();
  }
  if (page === 'settings') applySettingsSection();
  terminalWorkspace?.setWorkspace(page === 'workspace' ? state.selected : null);
  for (const name of ['home', 'workspace', 'components', 'settings']) {
    const id = name + '-link', active = name === page;
    $(name + '-view').hidden = name !== page;
    const link = $(id);
    if (link) {
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  history();
  document.querySelector('main').scrollTo(0, 0);
  if (page === 'workspace') document.dispatchEvent(new Event('room:workspace-visible'));
}

function openTerminal(provider) {
  terminalWorkspace.openProvider(provider, state.root, {interactive:state.connection.providers?.some(item=>item.id===provider&&item.setupRequired)});
}


function showSettings(section = 'agents') {
  settingsSection = section;
  showPage('settings');
}

function applySettingsSection() {
  $('connection-panel').hidden = settingsSection !== 'agents';
  $('settings-appearance-panel').hidden = settingsSection !== 'appearance';
  for (const name of ['agents', 'appearance']) {
    const button = $('settings-' + name + '-link');
    button.classList.toggle('active', name === settingsSection);
    if (name === settingsSection) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}

function syncWindowAppearance() {
  if(document.documentElement.dataset.miniWorkbench)return;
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
  window.room.appearance({ background: composite(colors.getPropertyValue('--sidebar').trim()), foreground: composite(colors.getPropertyValue('--text').trim()) }).catch(toast);
}

document.addEventListener('room:modal-change', syncWindowAppearance);

function applyTheme(theme) {
  if(document.documentElement.dataset.miniWorkbench)theme='dark';
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark';
  const label = dark ? '라이트 모드로 전환' : '다크 모드로 전환';
  $('theme-toggle').setAttribute('aria-label', label);
  $('theme-toggle').title = label;
  $('theme-label').textContent = dark ? '다크 모드' : '라이트 모드';
  $('theme-dark-mode').toggleAttribute('hidden', !dark);
  $('theme-light-mode').toggleAttribute('hidden', dark);
  document.querySelectorAll('[data-settings-theme]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.settingsTheme === theme)));
  try { if(!document.documentElement.dataset.miniWorkbench)localStorage.setItem('empty-room-theme', theme); } catch {}
  syncWindowAppearance();
}

$('theme-toggle').onclick = () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
applyTheme(document.documentElement.dataset.theme);
document.querySelector('.glow').addEventListener('animationend', () => {
  document.documentElement.classList.add('lamp-lit');
}, { once: true });
window.RoomShowcase($('components-view'));
terminalWorkspace = window.RoomTerminalSessions({ onError: toast });
const homeComposer = document.querySelector('#home-view .composer');
homeInput = window.RoomUI.chatInput({ textarea: $('prompt'), submit: $('start'), header: homeComposer.querySelector('.project-row'), controls: $('home-settings-trigger'), label: '에이전트에게 맡길 작업' });
homeComposer.replaceWith(homeInput.element);
roomInput = window.RoomUI.chatInput({ element: $('message-form'), textarea: $('message-body'), submit: $('message-send'), status: $('message-delivery'), label: '코디네이터에게 메시지', maxLength: 16000 });
workspace = window.RoomWorkspace({ getRun: () => state.runs.get(state.selected), getModels: () => state.connection.models || [], terminals: terminalWorkspace, labels, relativeTime, input: roomInput, onStop: confirmStop });
$('workspace-view').querySelector('.room-header-actions').append($('room-chat-actions'));
messageQueue = window.RoomMessageQueue({ input: roomInput, getRun: () => state.runs.get(state.selected), onError: toast, send: async item => {
  const message = await request('run.message', { runId: item.runId, target: 'coordinator', body: item.text, attachments: item.attachments.map(attachment => attachment.id), clientOperationId: item.id });
  if (state.selected === item.runId) $('message-delivery').textContent = message.delivery === 'continued' ? '같은 작업실에서 대화를 이어갑니다.' : message.delivery === 'steered' ? '진행 중인 턴에 전달했습니다.' : '코디네이터 수신함에 접수했습니다.';
  return message;
} });
workspace.render(null);
workerSetup = window.RoomWorkerSetup({ getState: () => state, getCoordinator: () => ({model:$('model').value,effort:coordinatorEffort}), request, openTerminal, showSettings, onError: toast });
$('model').closest('label').hidden = true;
homeModelPicker = window.RoomModelPicker({title:'프로바이더 · 모델 선택',compact:true,getLoading:()=>state.loading,getProviders:()=>state.agents.filter(agent=>agent.installed&&agent.enabled&&agent.orchestration&&state.connection.providers?.some(provider=>provider.id===agent.id)).map(agent=>({id:agent.id,name:agent.name,models:(state.connection.models||[]).filter(model=>model.provider===agent.id)})),getProvider:()=>state.agents.find(agent=>agent.id===state.defaultProvider)?.name||state.defaultProvider,getModels:()=>(state.connection.models||[]).filter(model=>model.provider===state.defaultProvider),getValue:()=>({model:$('model').value,effort:coordinatorEffort}),onError:toast,onChange:async value=>{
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
document.addEventListener('keydown',event=>{
  if (!event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase()!=='k' || event.isComposing || event.defaultPrevented || document.querySelector('dialog[open]') || event.target.closest?.('.terminal-surface')) return;
  event.preventDefault();
  showPage('home').then(()=>$('prompt').focus()).catch(toast);
});
$('room-start-new').onclick = () => showPage('home');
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
const homeLoading = element('div','bootstrap-state'), roomLoading = element('div','bootstrap-state');
homeInput.element.before(homeLoading); $('room-empty').before(roomLoading);
function renderBootstrap() {
  for (const area of [homeLoading, roomLoading]) {
    const showLoading = state.loading && area !== homeLoading;
    area.hidden = !showLoading && !state.loadError;
    area.replaceChildren();
    if (showLoading) area.append(window.RoomUI.loading({text:'작업 기록과 프로젝트 폴더를 불러오고 있습니다…'}));
    else if (state.loadError) area.append(element('p','ui-hint','작업실 정보를 불러오지 못했습니다.'),window.RoomUI.button({text:'다시 불러오기',icon:'refresh',variant:'outline',onClick:loadApp}));
  }
  homeInput.setDisabled(state.loading || !!state.loadError);
  homeModelPicker.update();
  $('choose-project').disabled = state.loading || !!state.loadError || state.selectingProject;
  renderProject(); render();
}
function renderProject() {
  const root=state.root;
  const waiting = state.loading || state.selectingProject;
  $('project-path').replaceChildren(...(waiting?[window.RoomUI.loading({text:state.loading?'프로젝트 폴더 불러오는 중…':'프로젝트 폴더 선택 중…',compact:true})]:[document.createTextNode(state.loadError?'프로젝트 정보를 불러오지 못했습니다.':root||'작업할 폴더를 선택해주세요')]));
  if (!waiting && !state.loadError && root) {
    const path=root.replace(/[\\/]+$/,'');
    const start=Math.max(path.lastIndexOf('\\'),path.lastIndexOf('/'))+1;
    $('project-path').replaceChildren(document.createTextNode(path.slice(0,start)),element('span','project-folder-name',path.slice(start)||root));
  }
  $('choose-project').setAttribute('aria-busy',String(waiting));
  $('choose-project').title=root||'작업할 프로젝트 폴더 선택';
  $('choose-project').setAttribute('aria-label',root?'프로젝트 폴더 변경: '+root:'작업할 프로젝트 폴더 선택');
}
$('choose-project').onclick = () => action($('choose-project'), async () => {
  state.selectingProject=true;renderProject();
  try { const root = await window.room.chooseProject(); if (root) state.root=root; }
  finally { state.selectingProject=false;renderProject(); }
});
$('start').onclick = async () => {
  if (state.loading || state.loadError) return;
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
  if (!$('demo').checked) {
    const setup=await request('cli.setup-status');
    state.connection.providers=(state.connection.providers||[]).map(provider=>({...provider,...setup.providers.find(item=>item.id===provider.id)}));
    workerSetup.render();agentManagement?.render();
    const selected=new Set([state.defaultProvider,...workerSetup.snapshot().map(worker=>worker.provider)]);
    const pending=setup.providers.filter(provider=>selected.has(provider.id)&&provider.setupRequired);
    if(pending.length) {
      const U=window.RoomUI,content=U.node('div','setup-required-list');
      content.append(U.node('p','ui-hint','아래 CLI의 초기 설정을 완료한 뒤 다시 전송해주세요. 작성한 요청과 첨부는 유지됩니다.'));
      for(const provider of pending) {
        const row=U.node('div','setup-required-row');
        row.append(U.node('strong','',provider.name),U.button({text:'초기 설정',icon:'terminal',variant:'outline',onClick:()=>{dialog.close();openTerminal(provider.id);}}));
        content.append(row);
      }
      const dialog=U.modal({title:'초기 설정이 필요합니다',content,footer:U.button({text:'닫기',onClick:()=>dialog.close()})});dialog.open();
      return;
    }
    workerSetup.validate();
  }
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
let stopPending = false;
async function confirmStop() {
  const run = state.runs.get(state.selected);
  if (stopPending || !run || ['completed','failed','stopped','blocked'].includes(run.status)) return;
  stopPending = true;
  try {
    const accepted = await window.RoomUI.confirm({title:'모든 작업을 중단할까요?',message:'코디네이터와 모든 워커의 현재 응답을 취소하고 배정·메시지 전달을 중단합니다. CLI 화면과 프로세스는 유지됩니다.',confirmText:'모든 작업 중단',cancelText:'계속 작업',clickOnly:true});
    if (!accepted) return;
    const current = state.runs.get(run.id);
    if (!current || (current.round||0)!==(run.round||0) || current.orchestrationStartedAt !== run.orchestrationStartedAt || ['completed','failed','stopped','blocked'].includes(current.status)) return;
    const updated = await request('run.stop',{runId:run.id});
    const latest = state.runs.get(updated.id);
    if (!latest || latest.sequence <= updated.sequence) state.runs.set(updated.id,updated);
    render();
  } catch(error) {toast(error);} finally {stopPending=false;}
}
document.addEventListener('keydown',event=>{
  if(document.documentElement.dataset.miniWorkbench)return;
  if(event.key!=='Escape'||event.isComposing||event.repeat||event.defaultPrevented||state.page!=='workspace')return;
  if(document.querySelector('dialog[open],[popover]:popover-open')||event.target.closest?.('.terminal-surface'))return;
  const run=state.runs.get(state.selected);
  if(!run||['completed','failed','stopped','blocked'].includes(run.status))return;
  event.preventDefault();confirmStop();
});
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
    const running = run && !['completed','failed','stopped','blocked'].includes(run.status);
    if (running) await request('run.message',{runId,target:'coordinator',body:payload.text,attachments:payload.attachments.map(item=>item.id),clientOperationId:crypto.randomUUID()});
    else messageQueue.enqueue(runId, payload);
    roomInput.clearSubmitted(payload);
    if (state.selected === runId) $('message-delivery').textContent = running ? '진행 중인 코디네이터 수신함에 전달했습니다.' : '전송 대기에 추가했습니다. 순서대로 전달합니다.';
    messageQueue.update(run);
  } catch (error) { toast(error); }
  finally { sendingOpinion = false; roomInput.setBusy(false); render(); }
};

window.room.subscribe(event => {
  if(event.type==='workbench.agents') {agentManagement?.load();return;}
  if(event.type==='workbench.project') {state.root=event.root;renderProject();return;}
  if(event.type==='workbench.selection'&&!document.documentElement.dataset.miniWorkbench) {
    state.selected=event.runId;render();showPage(event.runId?'workspace':'home',{record:false}).catch(toast);return;
  }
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

function loadApp() {
  state.loading=true;state.loadError=null;renderBootstrap();
  return window.room.bootstrap().then(value => {
    $('backend-dot').classList.add('online'); $('backend-state').textContent = '작업실 준비됨';
    state.root = value.settings.projectRoot || '';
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
    state.loading=false;renderBootstrap();
    document.dispatchEvent(new Event('room:loaded'));
  }).catch(error => {
    state.loading=false;state.loadError=error.message||String(error);renderBootstrap();
    $('backend-state').textContent = '준비 실패'; cliConnection.disconnected(error.message);
    document.dispatchEvent(new Event('room:loaded'));
  });
}
loadApp();
window.addEventListener('storage',event=>{
  if(event.key!=='empty-room.coordinator-model'||!event.newValue)return;
  try {
    const value=JSON.parse(event.newValue);
    if(typeof value.model!=='string')return;
    coordinatorModel=value.model;coordinatorEffort=value.effort||null;$('model').value=value.model;
    homeModelPicker?.update();workerSetup?.render();
  } catch {}
});
