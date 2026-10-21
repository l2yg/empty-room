window.RoomWorkspace = ({ getRun, labels, terminals, input }) => {
  const U = window.RoomUI;
  const $ = id => document.getElementById(id);
  let transcriptKey = '', displayedRun = null;
  const drafts = new Map();
  const queueStatus=U.node('p','ui-hint');queueStatus.setAttribute('aria-label','팀 통신 상태');
  document.querySelector('.room-team > header').append(queueStatus);
  function showResult() {
    const run = getRun(); if (!run) return;
    const content = U.node('div');
    for (const [index, round] of (run.rounds || []).entries()) {
      content.append(U.node('h3', '', '이전 결과 ' + (index + 1)), U.node('pre', 'room-detail-output', round.summary || round.error || '저장된 결과가 없습니다.'));
    }
    if (run.summary || run.error) content.append(U.node('h3', '', '최근 결과'), U.node('pre', 'room-detail-output', run.summary || run.error));
    else content.append(U.node('p', 'ui-hint', '현재 요청의 최종 결과는 아직 없습니다.'));
    U.bottomSheet({ title: '작업 결과', content, size: 'lg' }).open();
  }
  $('room-chat-actions').append(U.dropdown({ text: '작업 메뉴', items: [{ label: '결과 보기', icon: 'check', onSelect: showResult }, { label: '코디네이터 CLI', icon: 'terminal', onSelect: () => openWorkerCli({ role: '코디네이터', terminalSessionId: getRun()?.coordinatorTerminalSessionId }) }] }).element);
  function openWorkerCli(worker) {
    if (worker.terminalSessionId) { terminals.openSheet(worker.terminalSessionId).catch(error=>U.toast({title:'CLI 조회 실패',description:error.message,variant:'info'})); return; }
    U.toast({ title: '워커 CLI 미연결', description: (worker.role || '이 워커') + '의 원본 CLI 세션이 연결되지 않았습니다.', variant: 'info' });
  }
  function bubble(author, body, own = false, delivery, attachments = []) {
    const root = U.node('article', 'room-chat-message' + (own ? ' is-user' : ''));
    const heading = U.node('div', 'room-chat-author');
    if (!own) {
      const avatar = U.node('span', 'room-chat-avatar'); avatar.append(U.icon('openai'));
      heading.append(avatar);
    }
    heading.append(U.node('span', '', author));
    if (own && delivery) heading.append(U.node('span', 'room-delivery', delivery === 'continued' ? '이어서 요청함' : delivery === 'steered' ? '진행 중인 턴에 전달됨' : delivery === 'inbox' ? '접수됨 · 수신함 대기' : '전달 중'));
    root.append(heading, U.node('div', 'room-chat-body', body));
    if (attachments.length) root.append(U.attachmentList(attachments));
    return root;
  }
  function agentMessage(run, message) {
    const worker = run.workers.find(item => item.id === message.from) || (run.rounds || []).flatMap(round => round.workers || []).find(item => item.id === message.from);
    const root = bubble((worker?.role || message.from) + ' → 코디네이터', message.body, false, undefined, message.attachments || []);
    root.classList.add('is-agent');
    root.querySelector('.room-chat-avatar').replaceChildren(U.icon('terminal'));
    const states = { queued: '수신 대기', delivered: '전달됨 · 확인 대기', acknowledged: '수신 확인', superseded: '새 상태로 대체됨' };
    const status = states[message.queueState] || (message.readBy?.includes('coordinator') ? '수신 확인' : '전달 기록');
    root.querySelector('.room-chat-author').append(U.node('span', 'room-delivery', status));
    return root;
  }
  function render(run) {
    if (displayedRun !== (run?.id || null)) {
      if (displayedRun) drafts.set(displayedRun, input.getDraft());
      displayedRun = run?.id || null;
      input.setDraft(drafts.get(displayedRun));
      $('message-delivery').textContent = 'Ctrl+Enter로 보내기';
    }
    const running = run && !['completed', 'failed', 'stopped', 'blocked'].includes(run.status);
    $('home-run-note').textContent = [...document.querySelectorAll('#history .history-item')].length ? '진행 중인 작업과 기록은 사이드바에서 다시 열 수 있어요.' : '';
    $('room-empty').hidden = !!run; $('room-layout').hidden = !run;
    $('run-title').textContent = run?.prompt || '작업실';
    $('room-project').textContent = run?.projectRoot || '';
    $('run-status').textContent = run ? (run.demo ? '데모 · ' : '') + (labels[run.status] || run.status) : '대기';
    $('run-status').dataset.status = run?.status || 'pending'; $('stop').hidden = !running;
    input.setDisabled(!run);
    $('message-send').setAttribute('aria-label', running ? '의견 보내기' : '이어서 보내기');
    $('message-send').title = running ? '의견 보내기' : '이어서 보내기';
    $('message-body').placeholder = running ? '다음 요청을 남겨주세요. 완료 후 순서대로 전달하거나 대기열에서 지금 전달할 수 있어요.' : '이어서 질문하거나 다음 작업을 알려주세요. 지금까지의 맥락을 유지합니다.';
    if (!run) return;
    const queue=run.mailbox||{};
    queueStatus.textContent=`수신 대기 ${queue.queued||0} · 미해결 질문 ${queue.openQuestions||0}`+((queue.queued||0)>0?` · 최장 ${Math.round(queue.oldestSeconds||0)}초`:'');
    const messages = run.messages.filter(message => message.to === 'coordinator' || message.from === 'coordinator' && ['user', 'all'].includes(message.to));
    const signature = JSON.stringify([run.id, run.prompt, run.attachments, messages, run.workers.map(worker => [worker.id, worker.role]), run.summary, run.error, run.status, run.coordinatorTerminalState, run.coordinatorTerminalSessionId]);
    if (signature !== transcriptKey) {
      const scroll = $('conversation-scroll'), nearBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
      const changedRun = $('coordinator-chat').dataset.run !== run.id;
      const nodes = [bubble('나', run.prompt, true, undefined, run.attachments || [])];
      for (const message of messages) nodes.push(!['user', 'coordinator'].includes(message.from) ? agentMessage(run, message) : bubble(message.from === 'user' ? '나' : '코디네이터', message.body, message.from === 'user', message.from === 'user' ? message.delivery || 'pending' : undefined, message.attachments || []));
      if (run.summary && !messages.some(message => message.from === 'coordinator' && message.body === run.summary)) nodes.push(bubble('코디네이터', run.summary));
      if (run.error) nodes.push(bubble('작업실 알림', run.error));
      if (running) {
        const waiting = run.coordinatorTerminalState === 'connecting';
        const progress = U.node('div', 'room-chat-progress');
        progress.append(U.node('p', '', waiting ? '코디네이터 CLI 실행됨 · 작업실 MCP 연결 대기 중입니다. 로그인·신뢰·권한 안내가 있는지 CLI에서 확인해주세요.' : run.status === 'planning' ? '코디네이터가 작업을 계획하고 있습니다…' : '작업을 진행하고 있습니다. 중간에 의견을 남겨도 괜찮아요.'));
        if (run.coordinatorTerminalSessionId) progress.append(U.button({text:'코디네이터 CLI 열기',icon:'terminal',variant:'ghost',size:'sm',onClick:()=>openWorkerCli({role:'코디네이터',terminalSessionId:run.coordinatorTerminalSessionId})}));
        nodes.push(progress);
      }
      $('coordinator-chat').replaceChildren(...nodes); $('coordinator-chat').dataset.run = run.id;
      transcriptKey = signature;
      if (changedRun || nearBottom) requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; });
    }
    const count = Math.max(run.workers.length, Math.min(4, run.maxWorkers || 4));
    $('worker-count').textContent = run.workers.length + ' / ' + count;
    $('agents').replaceChildren(...Array.from({ length: count }, (_, index) => {
      const worker = run.workers[index];
      const row = worker ? U.button({ variant: 'ghost', onClick: () => openWorkerCli(worker) }) : U.node('div');
      row.className = 'room-worker-row' + (worker ? '' : ' is-unassigned');
      if (worker) { row.title = (worker.role || '워커') + ' · CLI 보기'; row.setAttribute('aria-label', row.title); }
      row.append(U.node('span', 'room-worker-number', String(index + 1).padStart(2, '0')));
      const copy = U.node('div', 'room-worker-copy');
      copy.append(U.node('strong', '', worker?.role || (run.status === 'planning' ? '미배정' : '미사용')), U.node('small', '', worker ? worker.provider || (run.demo ? '데모' : 'Codex') : run.status === 'planning' ? '코디네이터 배정 대기' : '배정된 작업 없음'));
      row.append(copy, U.badge({ text: worker?.power==='off'?'OFF':worker?.power==='draining'?'종료 대기':worker ? labels[worker.status] || worker.status : '대기', status: worker?.status || 'pending' }));
      return row;
    }));
  }
  return { render };
};
