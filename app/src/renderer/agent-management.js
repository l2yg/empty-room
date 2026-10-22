window.RoomAgentManagement = ({ container, hasActiveRun, onChange, onConnect, onTerminal, getConnection }) => {
  const U = window.RoomUI;
  const logos = { claude: 'claude-color', codex: 'openai', gemini: 'gemini-color', copilot: 'copilot-color', opencode: 'opencode', grok: 'grok', cursor: 'cursor', goose: 'goose', amp: 'amp-color', qwen: 'qwen-color', kimi: 'kimi-color', cline: 'cline', kiro: 'kiro-color', trae: 'trae-color', antigravity: 'antigravity-color', vibe: 'mistral-color', devin: 'devin-color', openclaw: 'openclaw-color' };
  let snapshot = { agents: [], defaultProvider: 'codex' }, busy = false, query = '', error = '';
  const header = U.node('div', 'agent-manager-heading');
  const title = U.node('h3', '', '에이전트');
  const refresh = U.button({ text: '새로고침', icon: 'refresh', variant: 'ghost', size: 'sm', onClick: () => load() });
  const add = U.button({ text: '직접 추가', icon: 'add', variant: 'outline', size: 'sm', onClick: addAgent });
  header.append(title, add, refresh);
  const search = U.input({ type: 'search', placeholder: '이름 또는 명령으로 에이전트 검색', onChange: value => { query = value.trim().toLowerCase(); render(); } }); search.setAttribute('aria-label', '에이전트 검색');
  const message = U.node('p', 'cli-inline-error'); message.setAttribute('role', 'alert'); message.hidden = true;
  const note = U.node('p', 'ui-hint', '설치 감지·활성화·기본값은 제공자별로 관리합니다. 설치 감지는 로그인이나 실행 연결을 의미하지 않습니다.');
  const lists = U.node('div', 'agent-manager-lists');
  container.append(header, search, note, message, lists);
  async function perform(work) {
    if (busy) return false;
    busy = true; error = ''; render();
    try { const result = await work(); if (result) { snapshot = result; onChange(snapshot); } return true; }
    catch (failure) { error = failure.message || String(failure); return false; }
    finally { busy = false; render(); }
  }
  async function load() { await perform(() => window.room.agents('list')); }
  function row(agent) {
    const result = U.node('article', 'agent-manager-row');
    result.classList.toggle('is-default', snapshot.defaultProvider === agent.id);
    const emblem = U.node('span', 'agent-manager-icon'); emblem.setAttribute('aria-hidden', 'true');
    if (agent.id === 'codex') emblem.append(U.icon('openai'));
    else if (logos[agent.id]) {
      const logo = U.node('img'); logo.src = '../../resources/icons/providers/' + logos[agent.id] + '.svg'; logo.alt = ''; logo.width = 26; logo.height = 26;
      logo.onerror = () => emblem.replaceChildren(U.icon('terminal'));
      emblem.append(logo);
    } else emblem.append(U.icon('terminal'));
    const identity = U.node('div', 'agent-manager-identity');
    const name = U.node('div', 'agent-manager-name', agent.name);
    if (snapshot.defaultProvider === agent.id) {
      const defaultLabel = U.node('span', 'agent-default-label');
      defaultLabel.append(U.icon('check'), U.node('span', '', '기본 도구'));
      name.append(defaultLabel);
    }
    const command = U.node('code', '', agent.command); command.title = agent.executable || agent.command;
    name.append(U.badge({ text: agent.installed ? '설치 감지됨' : '설치 확인 필요', status: agent.installed ? 'completed' : 'pending' }));
    const setup = getConnection?.()?.providers?.find(provider=>provider.id===agent.id);
    if (agent.orchestration) {
      const connection = getConnection?.() || {};
      const ready = connection.providers?.some(provider=>provider.id===agent.id);
      name.append(U.badge({ text: setup?.setupRequired ? '초기 설정 필요' : ready ? '터미널 실행 가능' : '연결 필요', status: ready && !setup?.setupRequired ? 'completed' : 'pending' }));
    }
    identity.append(name, command, U.node('small', '', agent.installed ? agent.orchestration ? '구조화 실행 연결 지원' : '실행 파일 감지됨 · 구조화 실행 어댑터 미연동' : agent.executable ? '저장된 실행 파일을 찾지 못했습니다.' : '설치 또는 경로 지정 필요'));
    const actions = U.node('div', 'agent-manager-actions');
    const primaryActions = U.node('div', 'agent-manager-actions-primary');
    const secondaryActions = U.node('div', 'agent-manager-actions-secondary');
    const toggle = U.node('button', 'agent-use-switch'); toggle.type = 'button';
    toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-label', agent.name + ' 사용'); toggle.setAttribute('aria-checked', String(agent.enabled));
    toggle.disabled = busy || hasActiveRun() || snapshot.defaultProvider === agent.id;
    toggle.title = snapshot.defaultProvider === agent.id ? '기본 도구는 사용 상태를 유지합니다.' : agent.enabled ? '사용 중지' : '사용하기';
    toggle.append(U.node('span', 'agent-switch-track'), U.node('span', '', agent.enabled ? '사용 중' : '사용 안 함'));
    toggle.onclick = () => perform(() => window.room.agents('save', { id: agent.id, enabled: !agent.enabled }));
    const defaultButton = U.button({ text: snapshot.defaultProvider === agent.id ? '기본 도구' : '기본으로 선택', variant: 'outline', size: 'sm', disabled: busy || hasActiveRun() || !agent.installed || !agent.enabled || snapshot.defaultProvider === agent.id, onClick: () => perform(() => window.room.agents('save', { id: agent.id, setDefault: true })) });
    const settings = U.button({ text: '연결 설정', icon: 'settings', size: 'sm', variant: 'ghost', disabled: busy || hasActiveRun(), onClick: () => configure(agent) });
    primaryActions.append(toggle,U.button({ text: setup?.setupRequired ? '초기 설정' : 'CLI 열기', icon: 'terminal', size: 'sm', variant: 'outline', disabled: busy || !agent.installed || !agent.enabled, onClick: () => onTerminal(agent.id) }),settings);
    secondaryActions.append(defaultButton);
    if (agent.docs) secondaryActions.append(U.button({ text: '설치 안내', icon: 'arrow_forward', size: 'sm', variant: 'ghost', disabled: busy, onClick: () => perform(() => window.room.agents('docs', { id: agent.id })) }));
    actions.append(primaryActions,secondaryActions); result.append(emblem, identity, actions); return result;
  }
  function render() {
    refresh.disabled = busy;
    refresh.querySelector('span:not(.ui-icon)').textContent = busy ? '확인 중…' : '새로고침';
    add.disabled = busy || hasActiveRun();
    title.textContent = '에이전트 · ' + snapshot.agents.length;
    message.textContent = error; message.hidden = !error;
    lists.replaceChildren();
    const filtered = snapshot.agents.filter(agent => (agent.name + ' ' + agent.command).toLowerCase().includes(query));
    for (const [installed, label] of [[true, '설치됨'], [false, '설치 가능']]) {
      const items = filtered.filter(agent => agent.installed === installed)
        .sort((a, b) => Number(b.id === snapshot.defaultProvider) - Number(a.id === snapshot.defaultProvider));
      const group = U.node('section', 'agent-manager-group');
      group.append(U.node('h4', '', label + ' · ' + items.length));
      if (items.length) group.append(...items.map(row));
      else group.append(U.node('p', 'ui-hint', installed ? '감지된 실행 파일이 없습니다.' : '해당하는 에이전트가 없습니다.'));
      lists.append(group);
    }
  }
  function configure(agent) {
    if (agent.orchestration) { onConnect(agent); return; }
    const path = U.input({ value: agent.executable, placeholder: '실행 파일 전체 경로' });
    const errorText = U.node('p', 'ui-field-error'); errorText.setAttribute('role', 'alert');
    const browse = U.button({ text: '파일 선택', variant: 'outline', onClick: async () => {
      try { const selected = await window.room.chooseCli(); if (selected) path.value = selected; }
      catch (failure) { errorText.textContent = failure.message; }
    } });
    const content = U.layout({ direction: 'column', children: [
      U.node('p', 'ui-hint', agent.orchestration ? '경로를 등록한 뒤 연결 화면에서 계정과 모델을 확인하세요.' : '이 CLI의 실행 파일·활성 상태·기본값을 관리할 수 있습니다. 현재 작업실의 구조화 실행 엔진은 Codex 전용이므로 등록만으로 작업이 실행되지는 않습니다.'),
      U.field({ label: '실행 파일', control: path, hint: '비워 저장하면 자동 감지 경로를 사용합니다.' }), browse, errorText
    ] });
    const save = U.button({ text: '경로 저장', variant: 'primary', onClick: async () => {
      save.disabled = true;
      const success = await perform(() => window.room.agents('save', { id: agent.id, executable: path.value }));
      save.disabled = false;
      if (success) modal.close(); else errorText.textContent = error;
    } });
    const footer = U.layout({ children: [U.button({ text: '닫기', variant: 'ghost', onClick: () => modal.close() }), save] });
    const modal = U.modal({ title: agent.name + ' 연결 설정', content, footer }); modal.open();
  }
  function addAgent() {
    const name = U.input({ placeholder: '에이전트 이름' }), command = U.input({ placeholder: '예: my-agent' });
    const errorText = U.node('p', 'ui-field-error'); errorText.setAttribute('role', 'alert');
    const content = U.layout({ direction: 'column', children: [U.field({ label: '이름', control: name }), U.field({ label: '실행 명령 이름', control: command, hint: '명령 이름만 입력하세요. 인수·권한 우회 옵션·토큰은 입력하지 않습니다.' }), errorText] });
    const save = U.button({ text: '등록', variant: 'primary', onClick: async () => {
      save.disabled = true; const success = await perform(() => window.room.agents('add', { name: name.value, command: command.value.trim() })); save.disabled = false;
      if (success) modal.close(); else errorText.textContent = error;
    } });
    const modal = U.modal({ title: '사용자 에이전트 추가', content, footer: save }); modal.open();
  }
  render();
  return { load, render, get value() { return snapshot; } };
};
