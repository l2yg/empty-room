window.RoomGlassShowcase = () => {
  const U = window.RoomUI;
  const root = U.node('div', 'glass-gallery');
  const intro = U.node('header', 'glass-intro');
  intro.append(U.node('span', 'eyebrow', 'FROSTED / TRANSLUCENT / SOFT'), U.node('h2', '', '빛을 담은 작업실'), U.node('p', 'muted', '반투명 표면, 은은한 하이라이트와 부드러운 가장자리. 색과 투명도를 바꾸며 모든 컴포넌트를 살펴보세요.'));
  const controls = U.node('div', 'glass-controls');
  const stage = U.node('div', 'glass-stage glass-page');
  const settings = { color: '#ffffff', opacity: .18, blur: 16 };
  const floating = new Set();
  const props = () => ({ variant: 'glass', glass: { ...settings } });
  function update() {
    stage.style.setProperty('--glass-color', settings.color);
    stage.style.setProperty('--glass-opacity', settings.opacity);
    stage.style.setProperty('--glass-blur', settings.blur + 'px');
    opacityLabel.textContent = '불투명도 · ' + Math.round(settings.opacity * 100) + '%';
    blurLabel.textContent = '흐림 · ' + settings.blur + 'px';
    for (const element of floating) {
      if (!element.isConnected) floating.delete(element);
      else U.appearance(element, props());
    }
  }
  const color = U.input({ type: 'color', value: settings.color, onChange: value => { settings.color = value; update(); } });
  const opacity = U.input({ type: 'range', value: 18, min: 0, max: 100, step: 1, onChange: value => { settings.opacity = Number(value) / 100; update(); } });
  const blur = U.input({ type: 'range', value: 16, min: 0, max: 40, step: 1, onChange: value => { settings.blur = Number(value); update(); } });
  const opacityField = U.field({ label: '불투명도 · 18%', control: opacity }); const opacityLabel = opacityField.querySelector('label');
  const blurField = U.field({ label: '흐림 · 16px', control: blur }); const blurLabel = blurField.querySelector('label');
  controls.append(U.field({ label: '유리 색상', control: color }), opacityField, blurField, U.button({ text: '기본값으로', variant: 'outline', icon: 'refresh', onClick: () => {
    Object.assign(settings, { color: '#ffffff', opacity: .18, blur: 16 }); color.value = '#ffffff'; opacity.value = 18; blur.value = 16; update();
  } }));
  root.append(intro, controls, stage, U.node('p', 'glass-note', '기본값: 무채색 투명 유리 · 불투명도 18% · 흐림 16px. 배경과 표면은 실제로 합성됩니다. 창 바깥의 운영체제 화면을 투과하는 기능은 포함하지 않습니다.'));
  stage.append(U.node('div', 'glass-stage-heading', 'EMPTY ROOM / GLASS COLLECTION'));
  const v = { variant: 'glass' };
  let dimVariant = 'dark';
  const row = (...children) => U.layout({ children, gap: 'sm' });
  const grid = (...children) => U.layout({ direction: 'grid', children, gap: 'lg' });
  const card = (title, children) => U.container({ ...v, title, children });
  function section(title, ...children) { const element = U.node('section', 'glass-section'); element.append(U.node('h3', '', title), ...children); stage.append(element); }
  function notify(title, tone = 'success') {
    const result = U.toast({ ...props(), tone, title, description: '유리 표면의 색상과 투명도를 적용했습니다.', position: 'top-center' }); floating.add(result.element);
  }

  section('01 / BUTTONS & ICONS', card('가벼운 조작', [row(
    U.button({ ...v, text: '새 작업', icon: 'add', onClick: () => notify('새 작업을 선택했습니다.') }),
    U.button({ ...v, text: '연결 확인', icon: 'check', onClick: () => notify('연결되었습니다.') }),
    U.button({ ...v, icon: 'settings', size: 'icon', label: '설정', onClick: () => notify('설정 미리보기', 'info') }),
    U.button({ ...v, text: '처리 중', loading: true }), U.button({ ...v, text: '비활성', disabled: true })
  ), row(...['folder', 'terminal', 'info', 'check', 'dark_mode', 'light_mode'].map(name => U.icon(name, v)))]));

  section('STATUS', row(U.badge({ ...v, text: '작업 중', status: 'running' }), U.badge({ ...v, text: '완료', status: 'completed' }), U.badge({ ...v, text: '대기', status: 'pending' })));
  const selection = U.node('p', 'ui-hint', '선택한 역할: 구현 에이전트');
  const role = U.select({ ...v, label: '유리 역할 선택', value: 'build', options: [{ value: 'build', label: '구현 에이전트' }, { value: 'review', label: '리뷰 에이전트' }, { value: 'coord', label: '코디네이터' }, { value: 'disabled', label: '사용할 수 없음', disabled: true }], onChange: value => { selection.textContent = '선택한 역할: ' + value; } });
  section('02 / INPUTS & SELECT', grid(card('입력', [U.layout({ direction: 'column', children: [
    U.field({ label: '작업 이름', control: U.input({ ...v, placeholder: '무엇을 만들어볼까요?' }) }),
    U.field({ label: '작업 설명', control: U.input({ ...v, type: 'textarea', rows: 3, placeholder: '함께 할 일을 남겨주세요.' }) }),
    U.field({ label: '비활성 입력', control: U.input({ ...v, value: '변경할 수 없는 값', disabled: true }) })
  ] })]), card('선택', [U.layout({ direction: 'column', children: [role.element, selection,
    U.choice({ ...v, label: '파일 수정 허용', checked: true }), U.choice({ ...v, label: '일부 선택', indeterminate: true }),
    U.choice({ ...v, label: '읽기 전용', type: 'radio', name: 'glass-mode', value: 'read', checked: true }),
    U.choice({ ...v, label: '편집 모드', type: 'radio', name: 'glass-mode', value: 'write' })
  ] })])));

  section('03 / DATE & TIME', grid(card('작업 기간', [U.datePicker({ ...v, mode: 'range', label: '유리 작업 기간', placeholder: '시작일 – 종료일' }).element]), card('시작 시간', [U.timePicker({ ...v, label: '유리 시작 시간', value: '09:00', minuteStep: 5 }).element])));

  section('04 / MODAL & NOTIFICATIONS', card('반투명 오버레이', [U.node('p', 'ui-hint', '고정 헤더·하단 버튼, 딤과 닫힘 동작은 동일합니다.'), row(U.choice({ ...v, type: 'radio', name: 'glass-dim-variant', label: '검정 딤', checked: true, onChange: () => { dimVariant = 'dark'; } }), U.choice({ ...v, type: 'radio', name: 'glass-dim-variant', label: '화이트 딤', onChange: () => { dimVariant = 'light'; } })), row(
    U.button({ ...v, text: '유리 모달 열기', onClick: () => {
      const content = U.layout({ direction: 'column', children: [U.field({ label: '작업 이름', control: U.input({ ...v, placeholder: '새로운 작업' }) }), U.input({ ...v, type: 'textarea', placeholder: '목표와 범위를 입력하세요.' }), U.choice({ ...v, label: '읽기 전용으로 시작', checked: true })] });
      const footer = row(U.button({ ...v, text: '취소', onClick: () => modal.close() }), U.button({ ...v, text: '시작하기', icon: 'arrow_forward', onClick: () => modal.close() }));
      const modal = U.modal({ ...props(), title: '함께 시작하는 작업', description: '유리 스타일 모달 미리보기', content, footer, dim: true, dimVariant });
      modal.open(); floating.add(modal.element);
    } }), U.button({ ...v, text: '유리 토스트', onClick: () => notify('작업 내용을 저장했습니다.') }),
    U.button({ ...v, text: '유리 스낵바', onClick: () => {
      const result = U.toast({ ...props(), title: '작업을 보관했습니다.', position: 'bottom-center', action: { label: '실행 취소', onClick: () => notify('취소했습니다.', 'info') } }); floating.add(result.element);
    } })
  )]));

  const items = [{ title: '프로젝트 구조 조사', description: '구현 에이전트', icon: 'folder', meta: '진행 중' }, { title: '결과 확인', description: '리뷰 에이전트', icon: 'check', meta: '대기' }];
  section('05 / LISTS, TABLES & TABS', grid(U.list({ ...v, items, onSelect: item => notify(item.title) }), U.table({ ...v, columns: [{ key: 'name', label: '에이전트' }, { key: 'status', label: '상태' }], rows: [{ name: 'agent-01', status: '작업 중' }, { name: 'agent-02', status: '대기' }] })),
    U.tabs({ ...v, label: '유리 보기 탭', items: [{ value: 'all', label: '전체', content: U.node('p', 'ui-hint', '같은 공간에서 각자의 역할로 함께 작업합니다.') }, { value: 'activity', label: '활동', content: U.node('p', 'ui-hint', '에이전트가 작업 결과를 공유했습니다.') }, { value: 'later', label: '준비 중', disabled: true }] }));

  const cli = U.cli({ ...v, title: 'Codex · glass-preview', lines: ['$ room.start --read-only', '✓ 프로젝트 연결됨', '→ 에이전트들이 작업실에 모였습니다.', '→ 결과를 기다리고 있습니다…'] });
  section('06 / CLI & AGENTS', cli.element, row(U.button({ ...v, text: '출력 추가', icon: 'add', onClick: () => cli.append('\n✓ 새로운 결과를 공유했습니다.') }), U.button({ ...v, text: '비우기', onClick: () => cli.clear() })),
    window.RoomComponents.agentCard({ id: 'glass-agent', role: '구현 에이전트', status: 'running', output: '새로운 작업을 준비하고 있습니다.' }, 0, { running: '작업 중' }, v));

  section('07 / FIELD & LAYOUT', U.layout({ ...v, direction: 'grid', children: [U.field({ ...v, label: '공통 필드', control: U.input({ ...v, placeholder: '각 요소에 variant: glass 지정' }), hint: '유리 필드와 입력의 조합입니다.' }), U.container({ ...v, title: '유리 컨테이너', description: '가로·세로·그리드 레이아웃에도 적용할 수 있습니다.', children: [U.button({ ...v, text: '다음으로', icon: 'arrow_forward' })] })] }));
  update();
  return root;
};
