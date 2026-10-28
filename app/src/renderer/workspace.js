window.RoomWorkspace = ({ getRun, getModels = () => [], labels, terminals, relativeTime, input, onStop }) => {
  const U = window.RoomUI, $ = id => document.getElementById(id), host = $('coordinator-cli');
  const drafts = new Map();
  const selectedParticipants = new Map();
  let browserSessions = [];
  function activityTime(workerId) {
    const line = U.node('small', 'room-cli-activity'); line.dataset.activityWorker = workerId; line.hidden = true;
    line.append(document.createTextNode('마지막 활동 · '), U.node('time'));
    return line;
  }
  function refreshActivityTimes() {
    const run = getRun(), sessions = terminals.sessions();
    for (const line of document.querySelectorAll('.room-cli-activity')) {
      const session = sessions.findLast(item => item.runId === run?.id && item.workerId === line.dataset.activityWorker);
      const timestamp = Number(session?.lastActivityAt);
      const date = new Date(timestamp * 1000);
      line.hidden = !Number.isFinite(timestamp) || timestamp <= 0 || !Number.isFinite(date.getTime());
      const time = line.querySelector('time');
      if (line.hidden) { delete time.dataset.createdAt; continue; }
      time.dataset.createdAt = String(timestamp);
      time.dateTime = date.toISOString();
      time.title = date.toLocaleString('ko-KR');
      time.textContent = relativeTime(timestamp);
    }
  }
  const memberStatus = status => status === 'completed' ? '응답 완료' : labels[status] || status;
  let selectedWorkerId = 'coordinator';
  const overviewHost = U.node('div', 'room-cli-overview'); overviewHost.id = 'room-cli-overview'; overviewHost.hidden = true; overviewHost.setAttribute('aria-label', '전체 CLI'); host.before(overviewHost);
  let overviewMode = false, overviewControl = null;
  let participantSignature = '', coordinatorSignature = '';
  let displayedRun = null, inlineKey = '', pendingKey = '', failedKey = '', mountVersion = 0;
  host.dataset.workerId = 'coordinator';
  let activityRun = null, messageStates = new Map(), activityTimer;
  const highlights = new Map();
  function generatingWorkers(run) {
    if (!run || ['completed', 'failed', 'stopped', 'blocked'].includes(run.status)) return [];
    return [...(run.coordinatorTurnActive ? ['coordinator'] : []), ...run.workers.filter(worker => worker.turnActive && worker.power !== 'off').map(worker => worker.id)];
  }
  function paintActivity() {
    clearTimeout(activityTimer);
    const now = Date.now();
    const active = new Set(document.hidden ? [] : generatingWorkers(getRun()));
    for (const [id, value] of highlights) if (value.until <= now) highlights.delete(id);
    for (const element of document.querySelectorAll('.room-worker-row[data-worker-id], .terminal-overview-card[data-worker-id], #coordinator-cli')) {
      const value = highlights.get(element.dataset.workerId);
      element.dataset.generating = String(active.has(element.dataset.workerId));
      if (value && !document.hidden) { element.dataset.communication = value.kind; element.dataset.communicationActive = 'true'; element.dataset.communicationLabel = value.label; }
      else { delete element.dataset.communicationActive; delete element.dataset.communicationLabel; }
    }
    if (highlights.size) activityTimer = setTimeout(paintActivity, Math.max(16, Math.min(...[...highlights.values()].map(value => value.until - now))));
  }
  function renderActivity(run) {
    const changedRun = activityRun !== run?.id;
    if (changedRun) { activityRun = run?.id; messageStates.clear(); highlights.clear(); }
    const recent = (run?.messages || []).slice(-80);
    const name = id => id === 'coordinator' ? '코디네이터' : id === 'all' ? '전체' : id === 'user' ? '나' : run.workers.find(worker => worker.id === id)?.role || id;
    const state = message => ({ queued: '전달 대기', delivered: '수신함 도착', acknowledged: '수신 확인', cancelled: '취소', superseded: '갱신됨' }[message.queueState] || (message.readBy?.length ? '읽음' : '기록됨'));
    for (const message of recent) {
      const before = messageStates.get(message.id), next = message.queueState || (message.readBy || []).join(',') || 'sent';
      if (!changedRun && before !== next && !document.hidden) {
        const until = Date.now() + 1800;
        if (before === undefined) highlights.set(message.from, { kind: 'send', until, label: name(message.to) + '에게 전달' });
        const targets = message.to === 'all' ? ['coordinator', ...run.workers.map(worker => worker.id)].filter(id => id !== message.from) : [message.to];
        for (const target of targets) highlights.set(target, { kind: next === 'acknowledged' || message.readBy?.includes(target) ? 'ack' : next === 'delivered' ? 'receive' : 'queued', until, label: name(message.from) + ' · ' + state(message) });
      }
      messageStates.set(message.id, next);
    }
    const ids = new Set(recent.map(message => message.id));
    for (const id of messageStates.keys()) if (!ids.has(id)) messageStates.delete(id);
    paintActivity();
  }
  const elapsed = U.node('span', 'room-elapsed'); elapsed.setAttribute('role', 'timer'); elapsed.setAttribute('aria-live', 'off');
  document.querySelector('.room-run-meta').append(elapsed);
  function updateElapsed() {
    const run = getRun(); elapsed.hidden = !run; if (!run) return;
    const active = !['completed', 'failed', 'stopped', 'blocked'].includes(run.status);
    const firstRequest = run.round ? run.messages.find(message => message.from === 'user' && message.round === run.round)?.createdAt : null;
    const started = Number(run.orchestrationStartedAt || firstRequest || run.createdAt);
    const end = active ? Date.now() / 1000 : Number(run.orchestrationEndedAt || run.updatedAt);
    const seconds = Math.max(0, Math.floor(end - started)) || 0;
    const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60), rest = seconds % 60;
    elapsed.textContent = (active ? '작업 중 · ' : '작업 시간 · ') + (hours ? hours + '시간 ' : '') + (hours || minutes ? minutes + '분 ' : '') + rest + '초';
  }
  setInterval(() => { if (document.visibilityState === 'visible') updateElapsed(); }, 1000);
  document.addEventListener('visibilitychange', updateElapsed);
  const queueStatus = U.node('p', 'ui-hint'); queueStatus.setAttribute('aria-label', '팀 통신 상태');
  document.querySelector('.room-team > header').append(queueStatus);
  function showResult() {
    const run = getRun(); if (!run) return;
    const content = U.node('div');
    for (const [index, round] of (run.rounds || []).entries()) content.append(U.node('h3', '', '이전 결과 ' + (index + 1)), U.node('pre', 'room-detail-output', round.summary || round.error || '저장된 결과가 없습니다.'));
    if (run.summary || run.error) content.append(U.node('h3', '', '최근 결과'), U.node('pre', 'room-detail-output', run.summary || run.error));
    else content.append(U.node('p', 'ui-hint', '현재 요청의 최종 결과는 아직 없습니다.'));
    U.bottomSheet({ title: '작업 결과', content, size: 'lg' }).open();
  }
  function showConversation() {
    const run = getRun(); if (!run) return;
    const content = U.node('div', 'room-conversation-record');
    content.append(U.node('h3', '', '나'), U.node('pre', 'room-detail-output', run.prompt));
    for (const message of run.messages) {
      const author = message.from === 'user' ? '나' : message.from === 'coordinator' ? '코디네이터' : run.workers.find(worker => worker.id === message.from)?.role || message.from;
      content.append(U.node('h3', '', author + ' → ' + message.to), U.node('pre', 'room-detail-output', message.body));
    }
    U.bottomSheet({ title: '대화 기록', content, size: 'lg' }).open();
  }
  async function openWorkerCli(worker) {
    const run = getRun(); if (!run) return;
    selectedWorkerId = worker.id; selectedParticipants.set(run.id, worker.id);
    if (overviewControl) await overviewControl.close({ animate: false });
    if (getRun()?.id === run.id) render(run);
  }
  function paintSelection() {
    renderBrowserButton();
    for (const row of document.querySelectorAll('.room-team .room-worker-row')) {
      const selected = row.dataset.workerId === selectedWorkerId;
      row.classList.toggle('is-selected', selected); row.setAttribute('aria-pressed', String(selected));
      row.setAttribute('aria-controls', host.id);
    }
  }
  const all = U.button({ text: 'CLI 한 번에 보기', icon: 'terminal', variant: 'outline', size: 'sm', onClick: async () => {
    if (overviewControl) { all.disabled = true; try { await overviewControl.close(); } finally { all.disabled = false; } return; }
    const run = getRun(); if (!run) return;
    const origins = new Map([...document.querySelectorAll('.room-worker-row[data-worker-id]')].map(row => [row.dataset.workerId, row.getBoundingClientRect()]));
    overviewMode = true; all.disabled = true;
    $('room-layout').classList.add('is-cli-overview'); overviewHost.hidden = false;
    all.replaceChildren(U.icon('terminal'), document.createTextNode('목록으로 돌아가기')); all.setAttribute('aria-expanded', 'true');
    const reset = () => {
      overviewMode = false; overviewControl = null;
      $('room-layout').classList.remove('is-cli-overview'); overviewHost.hidden = true;
      all.replaceChildren(U.icon('terminal'), document.createTextNode('CLI 한 번에 보기')); all.setAttribute('aria-expanded', 'false');
      renderSelectedCli(getRun());
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) document.querySelector('.room-team').animate([{ opacity: 0, transform: 'translateX(20px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
    };
    const getSlots = () => {
      const current = getRun(); if (current?.id !== run.id) return [];
      const count = Math.max(current.workers.length, Math.min(8, current.maxWorkers || 4));
      return [{ workerId: 'coordinator', name: '코디네이터' }, ...Array.from({ length: count }, (_, index) => ({ workerId: current.workers[index]?.id || 'worker-' + (index + 1), name: current.workers[index]?.role || '워커 ' + (index + 1), waiting: current.workers[index] ? 'CLI 준비 중' : current.status === 'planning' ? '미배정 · CLI 대기' : '미사용 · CLI 대기' }))];
    };
    try { await terminals.openAll(run.id, [run.coordinatorTerminalSessionId, ...run.workers.map(worker => worker.terminalSessionId)].filter(Boolean), { container: overviewHost, origins, getSlots, isCurrent:()=>getRun()?.id===run.id, onClose: reset, onReady: control => { overviewControl = control; all.disabled = false; if (getRun()?.id !== run.id) control.close({ animate: false }); } }); }
    catch (error) { reset(); U.toast({ title: error.message, variant: 'info' }); }
    finally { all.disabled = false; if (getRun()?.id !== run.id) overviewControl?.close({ animate: false }); }
  } });
  all.setAttribute('aria-controls', overviewHost.id); all.setAttribute('aria-expanded', 'false');
  const browserButton = U.button({ text: '브라우저 보기', icon: 'language', variant: 'outline', size: 'sm', onClick: async () => {
    const run = getRun(); if (!run) return;
    try { await window.room.browser('show', { runId: run.id, workerId: selectedWorkerId }); }
    catch (error) { U.toast({ title: error.message, variant: 'info' }); }
  } });
  function renderBrowserButton() {
    const run = getRun();
    browserButton.hidden = !run || !!run.demo;
    browserButton.disabled = !browserSessions.some(item => item.runId === run?.id && item.workerId === selectedWorkerId);
    const name = selectedWorkerId === 'coordinator' ? '코디네이터' : run?.workers.find(worker => worker.id === selectedWorkerId)?.role || '선택한 워커';
    browserButton.setAttribute('aria-label', name + ' 브라우저 보기');
    browserButton.title = browserButton.disabled ? '선택한 워커가 브라우저를 열면 볼 수 있습니다.' : '선택한 워커의 브라우저 창을 앞으로 가져옵니다.';
  }
  async function refreshBrowsers() {
    try { browserSessions = await window.room.browser('list'); }
    catch { browserSessions = []; }
    renderBrowserButton();
  }
  window.room.subscribe(event => { if (event.type === 'browser.changed') refreshBrowsers(); });
  refreshBrowsers();
  $('room-chat-actions').append(browserButton, all, U.dropdown({ text: '작업 메뉴', items: [
    { label: '결과 보기', icon: 'check', onSelect: showResult },
    { label: '대화 기록', icon: 'content_copy', onSelect: showConversation },
    { label: '코디네이터 CLI 보기', icon: 'terminal', onSelect: () => openWorkerCli({ id: 'coordinator' }) }
  ] }).element);
  function placeholder(text, retry) {
    const run = getRun(), worker = run?.workers.find(item => item.id === selectedWorkerId);
    const unassigned = selectedWorkerId !== 'coordinator' && !worker;
    const card = U.cliCard({title:selectedWorkerId === 'coordinator' ? '코디네이터' : worker?.role || '미사용 워커',disabled:true,empty:true,emptyMessage:unassigned ? '아직 역할이 배정되지 않았습니다.\n배정되면 이곳에 CLI가 표시됩니다.' : retry ? 'CLI 기록을 불러오지 못했습니다.\n상단의 다시 불러오기를 눌러주세요.' : text});
    if (retry) {
      card.element.querySelector('header').append(U.button({ text: '다시 불러오기', icon:'refresh', variant: 'ghost', size: 'sm', onClick: () => { failedKey = ''; renderSelectedCli(getRun(), {notifyFailure:true}); } }));
      const state = card.element.querySelector('.ui-cli-card-state');
      state.hidden = false; state.textContent = 'CLI 기록 조회 불가'; state.title = text;
    }
    host.replaceChildren(card.element);
  }
  function renderSelectedCli(run, {notifyFailure = false} = {}) {
    if (overviewMode) return;
    const worker = run?.workers.find(item => item.id === selectedWorkerId);
    const coordinator = selectedWorkerId === 'coordinator';
    const name = coordinator ? '코디네이터' : worker?.role || '미사용 워커';
    const id = terminals.sessions().findLast(session => session.runId === run?.id && session.workerId === selectedWorkerId)?.id || (coordinator ? run?.coordinatorTerminalSessionId : worker?.terminalSessionId);
    const key = (run?.id || '') + ':' + selectedWorkerId + ':' + (id || '') + ':' + (run?.demo ? 'demo' : 'cli');
    host.dataset.workerId = selectedWorkerId; host.setAttribute('aria-label', name + ' CLI');
    if (key !== inlineKey) {
      inlineKey = key; mountVersion++; pendingKey = ''; failedKey = '';
      host.dataset.runId = run?.id || ''; host.dataset.sessionId = id || '';
      terminals.release(host); placeholder(run?.demo ? '데모 모드에는 실제 CLI가 없습니다.' : id ? name + ' CLI를 불러오는 중…' : coordinator || worker ? name + ' CLI를 준비하고 있습니다.' : '미사용 · CLI 대기. 배정되면 이 자리에 연결됩니다.');
    }
    if (!run || run.demo || !id || pendingKey === key || failedKey === key || host.querySelector('.terminal-surface')) return;
    const version = mountVersion; pendingKey = key;
    terminals.mount(id, host, { provider: worker?.provider || run.provider, cwd: run.projectRoot, runId: run.id, workerId: selectedWorkerId }).then(mounted => {
      if (version !== mountVersion) return;
      if (!mounted && !host.querySelector('.terminal-surface')) placeholder('다른 CLI 보기에서 표시 중입니다. 해당 보기를 닫으면 돌아옵니다.');
      if (mounted && !matchMedia('(prefers-reduced-motion: reduce)').matches) host.animate([{ opacity: .5, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: 'ease-out' });
      paintActivity();
    }).catch(error => { if (version === mountVersion) { failedKey = key; placeholder(error.message, true); if (notifyFailure) U.toast({title:'CLI 불러오기 실패',description:error.message,variant:'info'}); } }).finally(() => { if (version === mountVersion) pendingKey = ''; });
  }
  function memberModel(run, worker) {
    const provider = worker?.provider || run.provider || 'codex';
    const follows = worker && !worker.id && worker.mode !== 'manual';
    const selection = !worker || follows ? run : worker;
    const models = getModels().filter(model => model.provider === provider);
    const otherProvider = follows && provider !== run.provider;
    const id = otherProvider ? null : selection.model;
    const model = models.find(item => item.id === id) || (!id ? models.find(item => item.default) || models[0] : null);
    const name = model?.name || model?.id || (id && !id.endsWith(':default') ? id : 'CLI 기본 모델');
    const effort = (otherProvider ? null : selection.effort) || model?.defaultEffort || '확인 안 됨';
    return { provider, name, effort };
  }
  function memberIcon(provider) {
    const avatar = U.node('span', 'room-member-icon');
    const logo = { claude: 'claude-color', gemini: 'gemini-color' }[provider];
    if (logo) { const image = U.node('img'); image.src = '../../resources/icons/providers/' + logo + '.svg'; image.alt = ''; image.width = 18; image.height = 18; avatar.append(image); }
    else avatar.append(U.icon(provider === 'codex' ? 'openai' : 'terminal'));
    avatar.title = provider; return avatar;
  }
  function memberDetails(model, demo) {
    const details = U.node('span', 'room-worker-model');
    details.append(U.node('small', 'room-worker-model-name', demo ? '데모 · ' + model.name : model.name), U.node('small', 'room-worker-effort', '추론 · ' + model.effort));
    details.title = model.provider + ' · ' + model.name + ' · 추론 ' + model.effort;
    return details;
  }
  function renderCoordinatorMember(run) {
    const session = terminals.sessions().findLast(item => item.id === run.coordinatorTerminalSessionId || item.runId === run.id && item.workerId === 'coordinator');
    const model = memberModel(run);
    const activity = ['completed', 'failed', 'stopped', 'blocked'].includes(run.status) ? run.status : run.coordinatorActivity || run.status;
    const activityText = { planning: '작업 배정 중', waiting: '워커 대기 중', reviewing: '결과 검토 중', coordinating: '조율 중', completed: '작업 완료' }[activity] || memberStatus(activity);
    const badgeStatus = ['reviewing', 'coordinating'].includes(activity) ? 'running' : activity === 'completed' ? 'waiting' : activity;
    const signature = JSON.stringify([run.id, model, run.status, activity, run.demo, session?.id, session?.exited]);
    if (coordinatorSignature === signature) return;
    coordinatorSignature = signature;
    const row = U.button({ variant: 'ghost', onClick: () => openWorkerCli({ id: 'coordinator', role: '코디네이터', provider: run.provider, terminalSessionId: session?.id || run.coordinatorTerminalSessionId }) });
    row.className = 'room-worker-row room-coordinator-row'; row.setAttribute('aria-label', '코디네이터 CLI 보기');
    row.dataset.workerId = 'coordinator';
    const copy = U.node('div', 'room-worker-copy'); copy.append(U.node('strong', '', '코디네이터'), memberDetails(model, run.demo), activityTime('coordinator'));
    row.append(memberIcon(model.provider), copy, U.badge({ text: session?.exited ? 'CLI 종료' : activityText, status: session?.exited ? 'stopped' : badgeStatus }));
    row.title = activity === 'waiting' ? '배정을 마치고 워커 결과나 조율 요청을 기다리고 있습니다. CLI 세션은 유지됩니다.' : '코디네이터의 현재 활동입니다. 전체 작업 상태는 상단에서 확인하세요.';
    $('coordinator-member').replaceChildren(row);
    paintSelection(); refreshActivityTimes();
  }
  function render(run) {
    terminals.setActivity(run?.id || null, generatingWorkers(run));
    if (displayedRun !== (run?.id || null)) {
      selectedWorkerId = selectedParticipants.get(run?.id) || 'coordinator';
      if (overviewControl) overviewControl.close({ animate: false });
      overviewMode=false;overviewHost.hidden=true;$('room-layout').classList.remove('is-cli-overview');
      all.replaceChildren(U.icon('terminal'),document.createTextNode('CLI 한 번에 보기'));all.setAttribute('aria-expanded','false');
      if (displayedRun) drafts.set(displayedRun, input.getDraft()); displayedRun = run?.id || null;
      input.setDraft(drafts.get(displayedRun)); $('message-delivery').textContent = 'Ctrl+Enter로 보내기';
    }
    const running = run && !['completed', 'failed', 'stopped', 'blocked'].includes(run.status);
    $('home-run-note').textContent = document.querySelectorAll('#history .history-item').length ? '진행 중인 작업과 기록은 사이드바에서 다시 열 수 있어요.' : '';
    $('room-empty').hidden = !!run; $('room-layout').hidden = !run;
    $('run-title').textContent = run?.prompt || '작업실'; $('run-title').title = run?.prompt || '';
    $('room-project').textContent = run?.projectRoot || '';
    $('run-status').textContent = run ? (run.demo ? '데모 · ' : '') + (labels[run.status] || run.status) : '대기';
    $('run-status').dataset.status = run?.status || 'pending'; updateElapsed();
    input.setDisabled(!run); input.setRunning(!!running, onStop); all.hidden = !run || !!run.demo;
    $('message-body').placeholder = running ? '의견을 입력하고 Ctrl+Enter로 전달하세요. 작업을 멈추려면 중단 버튼 또는 Esc를 누르세요.' : '이어서 질문하거나 다음 작업을 알려주세요. 지금까지의 맥락을 유지합니다.';
    renderBrowserButton(); renderSelectedCli(run); if (!run) { renderActivity(null); return; }
    renderCoordinatorMember(run);
    const queue = run.mailbox || {};
    queueStatus.textContent = `수신 대기 ${queue.queued || 0} · 미해결 질문 ${queue.openQuestions || 0}` + ((queue.queued || 0) > 0 ? ` · 최장 ${Math.round(queue.oldestSeconds || 0)}초` : '');
    const count = Math.max(run.workers.length, Math.min(8, run.maxWorkers || 4));
    $('worker-count').textContent = run.workers.length + ' / ' + count;
    const models = Array.from({ length: count }, (_, index) => memberModel(run, run.workers[index] || run.workerConfigs?.[index]));
    const signature = JSON.stringify([run.id, run.status, count, models, run.workers.map(worker => [worker.id, worker.role, worker.provider, worker.power, worker.status, worker.terminalSessionId, worker.routing])]);
    if (participantSignature !== signature) {
      participantSignature = signature;
      $('agents').replaceChildren(...Array.from({ length: count }, (_, index) => {
      const worker = run.workers[index];
      const row = U.button({ variant: 'ghost', onClick: () => openWorkerCli({ id: worker?.id || 'worker-' + (index + 1) }) });
      row.className = 'room-worker-row' + (worker ? '' : ' is-unassigned');
      row.dataset.workerId = worker?.id || 'worker-' + (index + 1);
      row.title = (worker?.role || '워커 ' + (index + 1)) + ' · CLI 보기'; row.setAttribute('aria-label', row.title);
      row.append(U.node('span', 'room-worker-number', String(index + 1).padStart(2, '0')), memberIcon(models[index].provider));
      const copy = U.node('div', 'room-worker-copy');
      copy.append(U.node('strong', '', worker?.role || (run.status === 'planning' ? '미배정' : '미사용')), memberDetails(models[index], run.demo));
      if (worker?.routing) {
        const route = U.node('small', '', '자동 · 코디네이터가 모델 선택');
        route.title = '설정된 프로바이더 안에서 작업에 맞는 모델·추론 강도를 선택합니다.'; copy.append(route);
      }
      copy.append(activityTime(worker?.id || 'worker-' + (index + 1)));
      row.append(copy, U.badge({ text: !worker || worker.power === 'off' ? 'OFF' : worker?.power === 'draining' ? '종료 대기' : memberStatus(worker.status), status: !worker || worker.power === 'off' ? 'stopped' : worker?.power === 'draining' || worker?.status === 'completed' ? 'waiting' : worker?.status || 'pending' }));
      if (worker?.status === 'completed') row.title += ' · 배정된 요청의 응답을 마쳤습니다. 전체 작업의 최종 검토 완료와는 별개입니다.';
      return row;
      }));
    }
    paintSelection(); renderActivity(run); refreshActivityTimes();
    overviewControl?.update();
  }
  document.addEventListener('room:terminal-list', () => { const run = getRun(); renderSelectedCli(run); if (run) renderCoordinatorMember(run); });
  document.addEventListener('room:terminal-placement', () => renderSelectedCli(getRun()));
  document.addEventListener('room:terminal-placement', paintActivity);
  document.addEventListener('visibilitychange', paintActivity);
  document.addEventListener('room:terminal-activity', refreshActivityTimes);
  document.addEventListener('room:terminal-list', refreshActivityTimes);
  document.addEventListener('room:workspace-visible', () => renderSelectedCli(getRun()));
  return { render };
};
