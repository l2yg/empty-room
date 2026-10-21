window.RoomCliConnection = ({ request, onConnection, hasActiveRun }) => {
  const $ = id => document.getElementById(id);
  let value = {}, busy = '', error = '', pending = false, ready = false, activePath = '', pollTimer, loginTimer;
  let refreshQueued = false;
  const authenticated = () => !!value.connected && (!!value.account || value.requiresAuth === false);
  const usable = () => authenticated() && !!value.models?.length;
  function stopLogin() { pending = false; clearTimeout(pollTimer); clearTimeout(loginTimer); }
  function render() {
    const path = $('cli-path').value.trim();
    const changing = !!activePath && path !== activePath;
    const locked = hasActiveRun();
    const status = busy === 'detect' ? '설치 확인 중' : busy === 'connect' ? '연결 중' : busy === 'login' ? '로그인 준비 중' : busy === 'status' ? '상태 확인 중' : pending ? '로그인 대기' : error ? '확인 필요' : usable() ? '사용 준비됨' : value.connected ? authenticated() ? '모델 확인 필요' : '로그인 필요' : path ? '연결 대기' : 'CLI 찾기';
    const badge = $('cli-connection-status'); badge.textContent = ready ? status : error ? '연결 불가' : '준비 중';
    badge.dataset.status = error ? 'failed' : usable() ? 'completed' : busy || pending ? 'running' : 'pending';
    $('cli-dot').classList.toggle('online', usable());
    $('cli-state').textContent = '기본 · '+(value.providers?.find(provider=>provider.id===value.defaultProvider)?.name||'CLI');
    $('connection-toggle').title = !ready ? 'CLI 준비 중' : usable() ? '연결됨' : pending ? '로그인 대기' : value.connected ? '연결 확인 필요' : 'CLI 연결하기';
    $('cli-summary').textContent = usable() ? '설치된 CLI '+value.providers.length+'개 · 작업 시작 시 실제 터미널을 실행합니다.' : '설치된 활성 CLI를 등록해주세요.';
    $('cli-guidance').textContent = !ready ? '앱 실행 엔진을 준비하고 있습니다.' : busy ? status + '… 잠시만 기다려주세요.' : pending ? '브라우저에서 로그인을 완료하세요. 이 화면에서 완료 여부를 자동 확인합니다.' : changing ? '경로가 변경되었습니다. 다시 연결하면 새 경로를 사용합니다.' : locked ? '작업이 진행 중입니다. 계정 상태는 확인할 수 있고 연결 경로는 작업 종료 후 바꿀 수 있습니다.' : usable() ? '이제 프로젝트와 요청을 선택해 작업을 시작할 수 있습니다.' : value.connected ? authenticated() ? '상태 새로고침으로 모델 목록을 다시 확인하세요.' : '기존 CLI 인증을 사용할 수 없으면 ChatGPT로 로그인하세요.' : path ? '연결하기를 눌러 CLI 실행과 계정 상태를 확인하세요.' : 'Codex CLI를 설치했거나 확장을 설치했다면 설치 다시 확인을 누르세요. 파일 경로를 직접 지정해도 됩니다.';
    $('cli-inline-error').textContent = error; $('cli-inline-error').hidden = !error;
    for (const [id, done] of [['cli-step-file', !!path], ['cli-step-link', !!value.connected], ['cli-step-account', usable()]]) $(id).classList.toggle('complete', done);
    $('connect').disabled = !ready || !!busy || locked || !path || usable() && !changing;
    $('connect').textContent = busy === 'connect' ? '연결 중…' : changing && value.connected ? '새 경로로 연결' : error ? '다시 연결' : 'CLI 연결하기';
    $('connect').hidden = value.connected && !changing && !error;
    $('login').hidden = !value.connected || authenticated();
    $('login').disabled = !ready || !!busy || pending;
    $('login').textContent = pending ? '브라우저에서 로그인 중…' : 'ChatGPT로 로그인';
    for (const id of ['detect-cli', 'browse-cli', 'cli-path']) $(id).disabled = !ready || !!busy || locked;
    $('refresh-account').disabled = !ready || !!busy || !value.connected;
    $('account-state').textContent = '로그인·권한 요청·실제 모델 선택은 각 CLI 터미널에서 확인합니다. 계정 인증 상태를 자동 판정하지 않습니다.';
    $('cli-account-dot').classList.toggle('online', authenticated());
    $('connection-panel').setAttribute('aria-busy', String(!!busy));
  }
  function update(next) {
    value = next;
    if (authenticated() || !value.connected) stopLogin();
    if (usable()) error = '';
    render();
  }
  async function operation(kind, work) {
    if (!ready || busy) return;
    busy = kind; error = ''; render();
    try { await work(); }
    catch (failure) { error = failure.message || String(failure); if (kind === 'login') stopLogin(); }
    finally {
      busy = ''; render();
      if (refreshQueued) { refreshQueued = false; if (value.connected) refresh(); }
    }
  }
  async function refresh() {
    if (busy) { refreshQueued = true; return; }
    if (!value.connected) return;
    await operation('status', async () => onConnection(await request('cli.status', { refreshModels: true })));
  }
  function poll() {
    clearTimeout(pollTimer);
    if (!pending) return;
    pollTimer = setTimeout(async () => {
      if (!pending) return;
      if (document.visibilityState === 'visible' && !busy) await refresh();
      poll();
    }, 3000);
  }
  $('cli-path').oninput = () => { error = ''; render(); };
  $('browse-cli').onclick = () => operation('browse', async () => {
    const path = await window.room.chooseCli();
    if (path) { $('cli-path').value = path; $('cli-advanced').open = true; }
  });
  $('detect-cli').onclick = () => operation('detect', async () => {
    const detected = await window.room.detectCli();
    if (detected.executable) { $('cli-path').value = detected.executable; }
    else { error = '자동 감지에서 실행 파일을 찾지 못했습니다. 파일을 직접 선택해주세요.'; $('cli-advanced').open = true; }
  });
  async function connect() {
    if (hasActiveRun()) return;
    await operation('connect', async () => {
    stopLogin(); const path = $('cli-path').value.trim();
    try {
      const result = await request('cli.connect', { executable: path });
      activePath = path; onConnection(result);
    } catch (failure) {
      try { onConnection(await request('cli.status')); } catch { onConnection({ connected: false, account: null, models: [] }); }
      throw failure;
    }
    });
  }
  $('connect').onclick = connect;
  $('refresh-account').onclick = refresh;
  $('login').onclick = () => operation('login', async () => {
    const result = await request('cli.login');
    if (result.authUrl) await window.room.openLogin(result.authUrl);
    if (authenticated()) return;
    pending = true;
    loginTimer = setTimeout(() => { stopLogin(); error = '로그인 확인 대기 시간이 지났습니다. 브라우저에서 완료했다면 상태를 새로고침하세요.'; render(); }, 120000);
    poll();
  });
  window.addEventListener('focus', () => { if (pending) refresh(); });
  window.addEventListener('beforeunload', stopLogin);
  render();
  return { update, render, refresh, accountChanged(success) {
    if (success === false) { stopLogin(); error = '로그인이 완료되지 않았습니다. 다시 시도해주세요.'; render(); return; }
    refresh();
  }, bootstrap(executable, detected, connection) {
    ready = true; $('cli-path').value = executable || detected || '';
    activePath = connection.connected ? executable || detected || '' : '';
    update(connection);
    if (!$('cli-path').value) $('cli-advanced').open = true;
    if (connection.connected) return;
    if ($('cli-path').value) return connect();
  }, disconnected(message) { stopLogin(); ready = false; value = {}; error = message || '실행 엔진과 연결이 끊겼습니다.'; render(); } };
};
