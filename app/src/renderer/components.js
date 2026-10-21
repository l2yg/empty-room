window.RoomComponents = (() => {
  function node(tag, className, text) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
  }

  function agentCard(worker, index, labels) {
    const card = node('article', 'agent-card');
    card.dataset.worker = worker.id;
    card.dataset.status = worker.status;
    const header = node('div', 'agent-top');
    const name = node('div', 'agent-name', worker.role);
    const coordinator = worker.id === 'coordinator';
    name.append(node('small', '', coordinator ? 'COORDINATOR' : (worker.kind === 'review' ? 'REVIEW ' : 'AGENT ') + String(index + 1).padStart(2, '0')));
    header.append(node('div', 'agent-avatar', coordinator ? 'c' : String(index + 1)), name, node('span', 'agent-status', labels[worker.status] || worker.status));
    card.append(header, node('pre', 'agent-output' + (worker.error ? ' agent-error' : ''), worker.error || worker.output || '맡은 일을 준비하고 있습니다.'));
    return card;
  }

  function gallery(container, labels, notify) {
    const intro = node('header', 'catalog-intro');
    intro.append(node('span', 'eyebrow', 'THE WORKSHOP TOOLBOX'));
    const title = node('h1', '', '공통 컴포넌트');
    title.id = 'components-title';
    intro.append(title, node('p', 'muted', '작업실을 구성하는 작은 도구들. 입력과 버튼을 직접 눌러 상태를 살펴보세요.'));
    container.append(intro);
    function section(title, description) {
      const block = node('section', 'catalog-section');
      const heading = node('div', 'catalog-heading');
      heading.append(node('h2', '', title), node('p', 'muted', description));
      block.append(heading);
      container.append(block);
      return block;
    }

    const palette = section('01 · 색과 분위기', '어두운 바탕, 따뜻한 전구색, 차분한 상태색을 사용합니다.');
    const swatches = node('div', 'catalog-swatches');
    for (const [token, name] of [['bg', '배경'], ['panel', '패널'], ['line', '경계'], ['text', '본문'], ['muted', '보조 문구'], ['accent', '강조'], ['green', '연결']]) {
      const swatch = node('div', 'catalog-swatch swatch-' + token);
      swatch.append(node('span', 'swatch-color'), node('strong', '', name), node('code', '', '--' + token));
      swatches.append(swatch);
    }
    palette.append(swatches);

    const buttons = section('02 · 버튼', '주요 동작, 보조 동작, 텍스트 동작과 중단 상태.');
    const row = node('div', 'catalog-row');
    for (const [className, text] of [['primary', '주요 버튼'], ['secondary', '보조 버튼'], ['text-button', '텍스트 버튼'], ['danger', '중단 버튼'], ['primary', '비활성 버튼']]) {
      const button = node('button', className, text);
      button.type = 'button';
      button.disabled = text === '비활성 버튼';
      button.onclick = () => notify(text + '을 눌렀습니다. 컴포넌트 미리보기입니다.');
      row.append(button);
    }
    buttons.append(row);

    const inputs = section('03 · 입력', '기본 입력, 비활성 입력, 선택, 체크박스와 긴 요청.');
    const fields = node('div', 'catalog-fields');
    function field(text, control) {
      const label = node('label', 'catalog-field');
      label.append(node('span', '', text), control);
      fields.append(label);
    }
    const input = node('input'); input.placeholder = '작업 이름을 입력하세요';
    field('기본 입력', input);
    const disabled = node('input'); disabled.value = '변경할 수 없는 값'; disabled.disabled = true;
    field('비활성 입력', disabled);
    const select = node('select');
    for (const text of ['코디네이터', '구현 에이전트', '리뷰 에이전트']) select.append(node('option', '', text));
    field('역할 선택', select);
    const check = node('input'); check.type = 'checkbox';
    const checkLabel = node('label', 'check catalog-check'); checkLabel.append(check, document.createTextNode('파일 수정 허용')); fields.append(checkLabel);
    const textarea = node('textarea'); textarea.rows = 3; textarea.placeholder = '함께 할 작업을 남겨주세요.';
    field('작업 요청', textarea);
    inputs.append(fields);

    const statuses = section('04 · 상태', '실행 상태와 CLI 연결 표시.');
    const badges = node('div', 'catalog-row');
    for (const [status, text] of Object.entries(labels)) {
      const badge = node('span', 'badge', text);
      badge.dataset.status = status;
      badges.append(badge);
    }
    const connections = node('div', 'catalog-row');
    for (const connected of [false, true]) {
      const item = node('span', 'catalog-connection');
      item.append(node('span', 'status-dot' + (connected ? ' online' : '')), document.createTextNode(connected ? 'Codex 연결됨' : '연결 대기'));
      connections.append(item);
    }
    statuses.append(badges, connections);

    const agents = section('05 · 에이전트 카드', '실제 작업실과 같은 카드로 작업 중·완료·실패를 표시합니다.');
    const cards = node('div', 'agents');
    const workers = [
      { id: 'coordinator', role: '코디네이터', status: 'running', output: '작업을 나누고 에이전트의 결과를 모으고 있습니다.' },
      { id: 'preview-worker', role: '구현 에이전트', status: 'completed', output: '구현을 마쳤습니다. 리뷰 에이전트에게 결과를 공유했습니다.' },
      { id: 'preview-reviewer', role: '리뷰 에이전트', kind: 'review', status: 'failed', error: '연결이 끊겼습니다. 연결 상태를 확인해주세요.' }
    ];
    workers.forEach((worker, index) => cards.append(agentCard(worker, index, labels)));
    agents.append(cards);

    const messages = section('06 · 대화와 빈 화면', '메시지의 발신·수신 대상, 본문과 기록이 없는 상태.');
    const message = node('div', 'message catalog-message');
    message.append(node('div', 'message-meta', '구현 에이전트 → 리뷰 에이전트 · 공유'), node('div', 'message-body', '공통 컴포넌트 구성을 마쳤습니다. 입력과 상태 표시를 확인해주세요.'));
    const empty = node('div', 'empty-room');
    empty.append(node('span', 'empty-mark', '⌑'), node('h3', '', '아직 조용한 방입니다.'), node('p', '', '첫 작업을 시작하면 에이전트들이 모입니다.'));
    messages.append(message, empty);
  }

  return { agentCard, gallery };
})();
