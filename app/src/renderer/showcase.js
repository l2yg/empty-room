window.RoomShowcase = container => {
  const U = window.RoomUI;
  const intro = U.node('header', 'catalog-intro');
  intro.append(U.node('span', 'eyebrow', 'WORKSHOP / COMPONENT LIBRARY'));
  const title = U.node('h1', '', '작업실의 도구들'); title.id = 'components-title';
  intro.append(title, U.node('p', 'muted', '같은 규칙으로 만들어진 작은 요소들. 눌러보고, 입력하고, 상태를 바꿔보세요.'));
  const standard = U.node('div');
  window.RoomComponentExamples(standard);
  const glass = window.RoomGlassShowcase();
  const views = U.tabs({ label: '컴포넌트 스타일', value: 'standard', items: [
    { value: 'standard', label: '기본 컴포넌트', content: standard },
    { value: 'glass', label: '유리 UI', content: glass }
  ], onChange: () => container.querySelectorAll('[popover]:popover-open').forEach(popup => popup.hidePopover()) });
  views.classList.add('component-style-tabs');
  container.replaceChildren(intro, views);
};

window.RoomComponentExamples = (container, { variant: catalogVariant, getGlass = () => ({}), onFloating } = {}) => {
  const base = window.RoomUI, U = { ...base };
  const style = () => ({variant:catalogVariant,glass:getGlass()});
  if (catalogVariant === 'glass') {
    for (const name of ['button','input','field','choice','select','modal','alert','confirm','toast','container','layout','list','table','tabs','disclosure','cli','cliCard','datePicker','timePicker','chatInput','segmentedControl','loading','badge','dropdown','sheet','bottomSheet']) {
      U[name] = (options = {}) => {
        const result = base[name]({...options,...style(),...(name === 'choice' && options.name ? {name:'glass-'+options.name} : {}),...(name === 'toast' ? {tone:options.tone || options.variant || 'info'} : {})});
        if (['modal','toast','sheet','bottomSheet'].includes(name) && result?.element) onFloating?.(result.element);
        return result;
      };
    }
    U.icon = (name, options = {}) => base.icon(name,{...options,...style()});
  }
  const navigation = U.node('div','showcase-nav');
  const standard = container; standard.append(navigation);
  function section(id, title, description, props) {
    const root = U.node('section', 'catalog-section showcase-section'); root.id = (catalogVariant === 'glass' ? 'glass-showcase-' : 'showcase-') + id;
    U.appearance(root,style());
    const heading = U.node('div', 'catalog-heading'); heading.append(U.node('h2', '', title), U.node('p', 'muted', description));
    root.append(heading, U.node('code', 'showcase-props', props));
    const link = U.node('a', '', title.split(' · ')[1] || title); link.href = '#' + root.id;
    link.onclick = event => { event.preventDefault(); root.scrollIntoView({ behavior: 'instant', block: 'start' }); };
    navigation.append(link); standard.append(root); return root;
  }
  function row(...children) { return U.layout({ children, gap: 'sm' }); }
  function grid(...children) { return U.layout({ direction: 'grid', children, gap: 'lg' }); }
  function notify(title) { U.toast({ title }); }

  const dialogs=section('dialogs','공통 알림 · 확인','알림은 확인 버튼, 확인창은 수락·취소 결과를 제공합니다. Escape·닫기는 취소로 처리합니다.','await alert({ title, message, confirmText })\nawait confirm({ title, message, confirmText, cancelText }) → boolean');
  dialogs.append(row(U.button({text:'알림 열기',icon:'info',variant:'outline',onClick:()=>U.alert({title:'안내',message:'변경 사항이 저장되었습니다.'})}),U.button({text:'확인창 열기',icon:'refresh',variant:'outline',onClick:async()=>{
    const accepted=await U.confirm({title:'기본값으로 되돌릴까요?',message:'공통 확인창 미리보기입니다. 실제 설정은 변경되지 않습니다.',confirmText:'네',cancelText:'아니요'});notify(accepted?'네를 선택했습니다.':'취소했습니다.');
  }})));

  dialogs.append(U.button({text:'클릭 전용 확인창',icon:'warning',variant:'outline',onClick:()=>U.confirm({title:'클릭으로만 선택하세요',message:'Esc·Enter·Space로 닫거나 응답할 수 없습니다. 버튼을 직접 클릭해주세요.',clickOnly:true})}));
  const segmentedSection = section('segmented', '공통 분할 선택', '아이콘 버튼으로 모드를 선택합니다. 방향키·Home·End로 이동할 수 있습니다.', 'segmentedControl({ items: [{ value, label, icon? }], value, label, onChange })');
  segmentedSection.append(U.segmentedControl({label:'모델 설정 방식',value:'auto',items:[{value:'auto',label:'자동',icon:'refresh'},{value:'manual',label:'수동',icon:'settings'}]}).element,
    U.button({text:'변경',icon:'expand_more',iconPosition:'end',variant:'outline',size:'sm',onClick:()=>notify('공통 아이콘 버튼')}));

  const chatInputs = section('chat-input', '공통 채팅 입력창', '이미지 붙여넣기·파일 드롭·첨부 제거·프리뷰·자동 높이·Ctrl+Enter 전송을 제공합니다. 5,000자 이상 텍스트는 전용 임시 파일로 저장합니다. 아래 입력은 모델을 호출하지 않습니다.', 'chatInput({ element?, textarea?, submit?, header?, controls?, status?, label, placeholder, maxLength, onSubmit }) → { element, snapshot, clearSubmitted, getDraft, setDraft, setBusy, setDisabled, destroy }');
  const chatPreview = U.node('div', 'showcase-chat-preview');
  const chatInput = U.chatInput({ placeholder: '이미지나 파일을 놓거나, 긴 텍스트를 붙여넣어 보세요.', onSubmit: async payload => {
    const message = U.node('article', 'room-chat-message is-user');
    message.append(U.node('div', 'room-chat-author', '나 · 미리보기'), U.node('div', 'room-chat-body', payload.text));
    if (payload.attachments.length) message.append(U.attachmentList(payload.attachments));
    chatPreview.append(message);
  } });
  chatInputs.append(chatPreview, chatInput.element);

  const buttons = section('buttons', '01 · 버튼', '호버·누름·포커스·비활성·로딩을 같은 규칙으로 표현합니다.', 'button({ text, variant: primary | secondary | outline | ghost | danger, size: sm | md | lg | icon, icon, disabled, loading, onClick })');
  buttons.append(row(...['primary', 'secondary', 'outline', 'ghost', 'danger'].map(variant => U.button({ text: variant, variant, onClick: () => notify(variant + ' 버튼을 눌렀습니다.') }))));
  buttons.append(U.node('h4', '', '크기와 상태'), row(U.button({ text: '작은 버튼', size: 'sm' }), U.button({ text: '기본 버튼', icon: 'add' }), U.button({ text: '큰 버튼', size: 'lg', variant: 'primary' }), U.button({ icon: 'settings', size: 'icon', label: '설정' }), U.button({ text: '비활성', disabled: true }), U.button({ text: '처리 중', loading: true })));

  const scrollbars = section('scrollbars','공통 스크롤바','배경이 비치는 트랙과 둥근 손잡이. 휠·드래그·키보드로 가로·세로 스크롤을 확인하세요.','공통 scrollbars.css · 기본/유리 배리언트 · 테마 색상 자동 적용');
  const scrollDemo = U.node('div','ui-scrollbar-demo'); scrollDemo.tabIndex=0; scrollDemo.setAttribute('role','region'); scrollDemo.setAttribute('aria-label','가로·세로 스크롤 미리보기'); U.appearance(scrollDemo,style());
  const scrollContent = U.node('div','ui-scrollbar-demo-content');
  for(let index=1;index<=20;index++) scrollContent.append(U.node('p','',String(index).padStart(2,'0')+' · 작업 기록 — 가로와 세로로 스크롤하며 손잡이의 기본·호버·드래그 상태를 확인하세요.'));
  scrollDemo.append(scrollContent); scrollbars.append(scrollDemo);

  const inputs = section('inputs', '02 · 입력', '입력 높이·경계·포커스 링·오류·도움말을 통일합니다.', 'input({ type, value, placeholder, disabled, readOnly, invalid, rows, onChange })\nfield({ label, control, hint, error })');
  inputs.append(grid(
    U.field({ label: '작업 이름', control: U.input({ placeholder: '작업 이름을 입력하세요' }), hint: '짧고 구체적인 이름을 사용하세요.' }),
    U.field({ label: '검색', control: U.input({ type: 'search', placeholder: '에이전트 검색' }) }),
    U.field({ label: '이메일', control: U.input({ type: 'email', placeholder: 'name@example.com' }) }),
    U.field({ label: '비밀번호', control: U.input({ type: 'password', value: 'example-password' }) }),
    U.field({ label: '숫자', control: U.input({ type: 'number', value: 2, min: 1, max: 4 }) }),
    U.field({ label: '오류 상태', control: U.input({ value: '잘못된 경로', invalid: true }), error: '프로젝트 폴더 경로를 확인해주세요.' }),
    U.field({ label: '비활성 입력', control: U.input({ value: '편집할 수 없습니다', disabled: true }) }),
    U.field({ label: '읽기 전용', control: U.input({ value: 'empty-room', readOnly: true }) }),
    U.field({ label: '파일 선택', control: U.input({ type: 'file', accept: '.md,.txt' }), hint: '미리보기용이며 파일을 읽거나 업로드하지 않습니다.' }),
    U.field({ label: '주소', control: U.input({ type: 'url', placeholder: 'https://example.com' }) }),
    U.field({ label: '범위', control: U.input({ type: 'range', min: 0, max: 100, value: 50 }) }),
    U.field({ label: '색상', control: U.input({ type: 'color', value: '#E5BD7F' }) })
  ));
  const text = U.field({ label: '작업 요청', control: U.input({ type: 'textarea', placeholder: '함께 할 작업과 원하는 결과를 남겨주세요.' }), hint: '여러 줄 입력도 같은 포커스 규칙을 사용합니다.' }); text.style.marginTop = '24px'; inputs.append(text);

  const selects = section('selects', '03 · Select / 팝오버', '직접 디자인한 팝오버. 방향키·Home/End·Enter·Escape·문자 검색을 지원합니다.', 'select({ options: [{ value, label, disabled }], value, placeholder, disabled, label, onChange }) → { element, value, setValue, close, destroy }');
  const options = [{ value: 'coordinator', label: '코디네이터' }, { value: 'builder', label: '구현 에이전트' }, { value: 'reviewer', label: '리뷰 에이전트' }, { value: 'unavailable', label: '사용할 수 없는 에이전트', disabled: true }];
  const selection = U.node('p', 'ui-hint', '선택한 역할: 코디네이터');
  const role = U.select({ options, value: 'coordinator', label: '역할 선택', onChange: value => { selection.textContent = '선택한 역할: ' + options.find(option => option.value === value).label; } });
  selects.append(grid(U.container({ title: '역할 선택', children: [role.element, selection] }), U.container({ title: '비활성', children: [U.select({ options, disabled: true, placeholder: '먼저 연결해주세요' }).element] })));
  selects.append(U.node('h4', '', '긴 목록과 스크롤'), U.select({ label: '워커 선택', options: Array.from({ length: 24 }, (_, index) => ({ value: String(index), label: '에이전트 ' + String(index + 1).padStart(2, '0') })) }).element);

  const choices = section('choices', '04 · 체크박스 / 라디오', '체크·혼합·비활성 상태와 키보드 선택을 지원합니다.', 'choice({ type: checkbox | radio, label, checked, indeterminate, disabled, name, value, onChange })');
  choices.append(grid(U.container({ title: '체크박스', children: [U.layout({ direction: 'column', gap: 'sm', children: [U.choice({ label: '파일 수정 허용', checked: true }), U.choice({ label: '선택 안 됨' }), U.choice({ label: '일부 선택', indeterminate: true }), U.choice({ label: '변경 불가', checked: true, disabled: true })] })] }), U.container({ title: '실행 방식', children: [U.layout({ direction: 'column', gap: 'sm', children: [U.choice({ type: 'radio', name: 'preview-mode', value: 'read', label: '읽기 전용', checked: true }), U.choice({ type: 'radio', name: 'preview-mode', value: 'write', label: '파일 수정 허용' }), U.choice({ type: 'radio', name: 'preview-mode', value: 'later', label: '사용할 수 없음', disabled: true })] })] })));

  const modals = section('modals', '05 · 모달', '헤더는 항상 고정하고 하단 버튼 영역은 고정 여부를 선택합니다. 콘텐츠에서 딤으로 드래그해도 닫히지 않습니다.', 'modal({ title, description, content, footer, footerFixed = true, dim = true, dimVariant = dark | light, closeOnDim = true, closeOnEscape = true, onClose }) → { element, open, close }');
  let dim = true, dimVariant = 'dark', closeOnDim = true, closeOnEscape = true, footerFixed = true, longContent = false;
  const closed = U.node('p', 'ui-hint', '모달을 열어 옵션을 확인하세요.');
  modals.append(row(U.choice({ label: '딤 표시', checked: true, onChange: value => { dim = value; } }), U.choice({ label: '딤에서 닫기', checked: true, onChange: value => { closeOnDim = value; } }), U.choice({ label: 'Escape로 닫기', checked: true, onChange: value => { closeOnEscape = value; } })));
  modals.append(row(U.choice({ label: '하단 버튼 고정', checked: true, onChange: value => { footerFixed = value; } }), U.choice({ label: '긴 본문 보기', onChange: value => { longContent = value; } })));
  modals.append(row(U.choice({ type: 'radio', name: 'modal-dim-variant', label: '검정 딤', checked: true, onChange: () => { dimVariant = 'dark'; } }), U.choice({ type: 'radio', name: 'modal-dim-variant', label: '화이트 딤', onChange: () => { dimVariant = 'light'; } })));
  const open = U.button({ text: '모달 열기', variant: 'primary', icon: 'add', onClick: () => {
    const content = U.layout({ direction: 'column', children: [U.field({ label: '작업 이름', control: U.input({ placeholder: '새 작업' }) }), U.node('p', 'ui-hint', '이 문장을 드래그해서 모달 바깥에서 마우스를 놓아보세요. 모달이 유지됩니다. 딤에서 누르고 딤에서 놓을 때만 닫힙니다.')] });
    if (longContent) for (let index = 1; index <= 10; index++) content.append(U.field({ label: '추가 항목 ' + index, control: U.input({ placeholder: '스크롤하며 헤더와 하단 고정 여부를 확인하세요.' }) }));
    const footer = row(U.button({ text: '취소', onClick: () => modal.close() }), U.button({ text: '확인', variant: 'primary', onClick: () => modal.close() }));
    const modal = U.modal({ title: '새 작업 만들기', description: '모든 예시는 로컬 미리보기입니다.', dim, dimVariant, closeOnDim, closeOnEscape, footerFixed, content, footer, onClose: () => { closed.textContent = '모달이 닫혔습니다. 초점이 열기 버튼으로 돌아옵니다.'; } });
    modal.open();
  } });
  modals.append(open, closed);

  const menus = section('dropdown', '드롭다운 메뉴', '값 선택용 Select와 별개로, 항목을 누르면 액션을 실행하는 메뉴입니다. 방향키·Home/End·문자 검색·Escape를 지원합니다.', 'dropdown({ text, label, items: [{ label, icon, shortcut, disabled, destructive, closeOnSelect, onSelect } | { type: separator }], align: start | end, side: top | bottom, disabled, variant, glass, onSelect }) → { element, trigger, open, close, destroy }');
  const menuItems = () => [
    { label: '새 작업', icon: 'add', onSelect: () => notify('새 작업을 선택했습니다.') },
    { label: '경로 복사', icon: 'content_copy', onSelect: () => notify('복사 액션 미리보기입니다.') },
    { type: 'separator' },
    { label: '사용할 수 없는 항목', disabled: true },
    { label: '작업 삭제', icon: 'close', destructive: true, onSelect: () => notify('삭제 액션 미리보기입니다.') }
  ];
  menus.append(row(U.dropdown({ text: '작업 메뉴', items: menuItems() }).element, U.dropdown({ text: '오른쪽 정렬', align: 'end', items: menuItems() }).element, U.dropdown({ text: '위로 열기', side: 'top', items: menuItems() }).element, U.dropdown({ text: '비활성', disabled: true, items: menuItems() }).element, U.dropdown({ text: '유리 메뉴', variant: 'glass', items: menuItems() }).element));

  const sheets = section('sheets', '시트 / 드로어', '기본적으로 사이드바를 제외한 영역에 시트와 딤을 표시합니다. 모달 방식이므로 열린 동안 배경 조작은 잠깁니다.', 'sheet({ side: bottom | top | left | right, size: sm | md | lg, excludeSidebar = true, ...modalProps })\nbottomSheet({ size, excludeSidebar = true, ...modalProps }) → { element, open, close }');
  let sheetDim = true, sheetCloseOnDim = true, sheetFixed = true, sheetLong = false;
  let sheetExcludeSidebar = true;
  sheets.append(row(U.choice({ label: '사이드바 영역 제외', checked: true, onChange: value => { sheetExcludeSidebar = value; } })));
  let sheetSize = 'md';
  sheets.append(row(U.choice({ label: '딤 표시', checked: true, onChange: value => { sheetDim = value; } }), U.choice({ label: '딤에서 닫기', checked: true, onChange: value => { sheetCloseOnDim = value; } }), U.choice({ label: '하단 버튼 고정', checked: true, onChange: value => { sheetFixed = value; } }), U.choice({ label: '긴 본문', onChange: value => { sheetLong = value; } })));
  sheets.append(U.select({ label: '시트 크기', value: sheetSize, options: ['sm', 'md', 'lg'].map(value => ({ value, label: value })), onChange: value => { sheetSize = value; } }).element);
  function openSheet(side, variant) {
    const content = U.layout({ direction: 'column', children: [U.field({ label: '작업 이름', control: U.input({ placeholder: '새 작업' }) }), U.node('p', 'ui-hint', '본문에서 누른 채 딤으로 이동해 놓아도 닫히지 않습니다. 딤에서 누르고 놓을 때만 닫힙니다.')] });
    if (sheetLong) for (let index = 1; index <= 15; index++) content.append(U.field({ label: '추가 항목 ' + index, control: U.input({ placeholder: '본문 스크롤 확인' }) }));
    const sheet = U.sheet({ side, size: sheetSize, excludeSidebar: sheetExcludeSidebar, variant, title: '작업 상세', description: '시트 컴포넌트 미리보기', content, dim: sheetDim, closeOnDim: sheetCloseOnDim, footerFixed: sheetFixed, footer: row(U.button({ text: '취소', onClick: () => sheet.close() }), U.button({ text: '확인', variant: 'primary', onClick: () => sheet.close() })) });
    sheet.open();
  }
  sheets.append(row(...['bottom', 'top', 'left', 'right'].map(side => U.button({ text: ({ bottom: '바텀시트', top: '상단 시트', left: '왼쪽 드로어', right: '오른쪽 드로어' })[side], variant: 'outline', onClick: () => openSheet(side) })), U.button({ text: '유리 바텀시트', onClick: () => openSheet('bottom', 'glass') })));

  const toasts = section('toasts', '06 · 토스트 / 스낵바', '6개 위치, 상태 아이콘, 설명·액션·닫기·노출 시간. 마우스와 포커스가 머물면 타이머를 멈춥니다.', 'toast({ title, description, variant: info | success | warning | error, position = top-center, duration = 4500, action: { label, onClick }, dismissible = true })\nposition: top-left | top-center | top-right | bottom-left | bottom-center | bottom-right (center-top 별칭 지원)');
  let position = 'top-center', variant = 'success', duration = 4500, dismissible = true;
  const positionSelect = U.select({ label: '알림 위치', value: position, options: U.positions.map(value => ({ value, label: value })), onChange: value => { position = value; } });
  const variantSelect = U.select({ label: '알림 종류', value: variant, options: ['info', 'success', 'warning', 'error'].map(value => ({ value, label: value })), onChange: value => { variant = value; } });
  toasts.append(grid(U.container({ title: '위치', children: [positionSelect.element] }), U.container({ title: '상태', children: [variantSelect.element] })));
  toasts.append(U.node('h4', '', '알림 옵션'), row(U.choice({ label: '닫기 버튼', checked: true, onChange: value => { dismissible = value; } }), U.choice({ label: '자동으로 닫지 않기', onChange: value => { duration = value ? 0 : 4500; } }), U.button({ text: '토스트 표시', variant: 'primary', onClick: () => U.toast({ title: '작업 내용을 저장했습니다.', description: '에이전트와 함께 다음 작업을 이어가세요.', position, variant, duration, dismissible }) }), U.button({ text: '스낵바 · 실행 취소', variant: 'outline', onClick: () => U.toast({ title: '항목을 보관했습니다.', position, variant: 'info', duration, dismissible, action: { label: '실행 취소', onClick: () => notify('보관을 취소했습니다.') } }) })));

  const containers = section('layout', '07 · 컨테이너 / 레이아웃', '동일한 여백과 반경으로 카드·가로·세로·그리드를 조합합니다.', 'container({ title, description, children, variant: default | muted | plain })\nlayout({ children, direction: row | column | grid, columns: 2 | 3, gap: sm | md | lg })');
  containers.append(U.layout({ direction: 'grid', columns: 3, children: ['default', 'muted', 'plain'].map(variant => U.container({ title: variant, description: '공통 컨테이너와 간격', variant, children: [U.button({ text: '다음 작업', variant: 'outline', size: 'sm' })] })) }));
  containers.append(U.node('h4', '', '가로 → 세로 조합'), U.container({ children: [U.layout({ direction: 'column', children: [row(U.icon('folder'), U.node('strong', '', '나의 작업실')), U.node('p', 'ui-hint', '같은 공간에서 각자의 역할로 작업합니다.'), row(U.button({ text: '프로젝트 선택', variant: 'primary' }), U.button({ text: '기록 보기', variant: 'ghost' }))] })] }));

  const lists = section('lists', '08 · 리스트 / 테이블', '구분선·호버·메타 정보·빈 데이터와 가로 스크롤을 제공합니다.', 'list({ items: [{ title, description, icon, meta }], onSelect })\ntable({ caption, columns: [{ key, label, render }], rows, emptyText })');
  const projects = [{ title: 'empty-room', description: '에이전트 오케스트레이션', icon: 'folder', meta: '방금' }, { title: '작업 기록', description: '완료한 작업과 결과', icon: 'check', meta: '3건' }, { title: 'CLI 연결', description: '도구와 계정 상태', icon: 'terminal', meta: '연결됨' }];
  lists.append(U.list({ items: projects, onSelect: item => notify(item.title + ' 선택') }), U.node('h4', '', '작업 테이블'), U.table({ columns: [{ key: 'name', label: '에이전트' }, { key: 'role', label: '역할' }, { key: 'status', label: '상태' }], rows: [{ name: 'agent-01', role: '구현', status: '작업 중' }, { name: 'agent-02', role: '리뷰', status: '대기' }, { name: 'coordinator', role: '조율', status: '완료' }] }), U.node('h4', '', '빈 테이블'), U.table({ columns: [{ key: 'name', label: '이름' }, { key: 'status', label: '상태' }], rows: [] }));

  const disclosures = section('disclosure', '접기 / 펼치기 · Disclosure', '추가 설정이나 설명을 필요할 때 펼칩니다. Enter·Space로 조작할 수 있습니다.', 'disclosure({ title, content, open = false, disabled = false, variant, glass, onChange }) → { element, open, setOpen }');
  disclosures.append(U.disclosure({ title: '실행 파일 경로 직접 지정', content: U.field({ label: '실행 파일', control: U.input({ placeholder: '실행 파일 전체 경로' }), hint: '접기·펼치기 예시입니다.' }) }).element,
    U.disclosure({ title: '기본으로 펼친 항목', open: true, content: U.node('p', 'ui-hint', '콘텐츠와 입력값은 접어도 유지됩니다.') }).element,
    U.disclosure({ title: '비활성 항목', disabled: true }).element,
    U.disclosure({ title: '유리 스타일', variant: 'glass', content: U.node('p', 'ui-hint', '공통 유리 스타일을 적용합니다.') }).element);

  const tabs = section('tabs', '09 · 탭바', '선택 표시, 비활성 탭, 방향키·Home/End로 이동합니다.', 'tabs({ items: [{ value, label, content, disabled }], value, label, onChange })');
  tabs.append(U.tabs({ label: '작업 보기', items: [{ value: 'overview', label: '전체', content: U.container({ title: '작업실 개요', description: '에이전트의 진행 상태와 결과를 모아봅니다.' }) }, { value: 'messages', label: '대화', content: U.list({ items: projects.slice(0, 2) }) }, { value: 'files', label: '파일', content: U.node('p', 'ui-hint', '아직 변경한 파일이 없습니다.') }, { value: 'later', label: '준비 중', disabled: true }] }));

  const terminal = section('cli', '10 · CLI 컨테이너', '텍스트 출력·스크롤·추가·비우기를 제공합니다. 명령 실행과 PTY 연결은 하지 않습니다.', 'cli({ title, lines, status }) → { element, append(text), clear() }');
  const cli = U.cli({ title: 'Codex · agent-01', lines: ['$ room.start --read-only', '✓ 프로젝트 연결됨', '→ coordinator: 에이전트 2명을 배정합니다.', '→ agent-01: 구조를 조사하고 있습니다.', '→ agent-02: 실행 방법을 확인하고 있습니다.', '', '작업 결과를 기다리고 있습니다…'] });
  const cliInput = U.node('textarea','ui-cli-card-demo'); cliInput.readOnly = true;
  cliInput.setAttribute('aria-label','CLI 수동 작성 예제');
  cliInput.value = '$ 작업실 CLI\n\n화면을 클릭해 수동 작성 잠금을 해제하세요.\n이 예제는 실제 CLI에 연결하지 않습니다.\n\n> ';
  const cliCard = U.cliCard({title:'CLI 카드 · 입력 잠금 예제',working:true,workingColor:'#e5bd7f',workingHighlightColor:'#fff1d6',onChange:writable=>{cliInput.readOnly=!writable;if(writable)cliInput.focus();}});
  cliCard.element.style.height = '220px';
  cliCard.element.style.marginBottom = '16px';
  cliCard.host.append(cliInput);
  let cliIsWorking = true;
  const cliWorking = U.segmentedControl({label:'CLI 카드 working prop',value:'working',items:[{value:'idle',label:'대기'},{value:'working',label:'작업 중'}],onChange:value=>{cliIsWorking=value==='working';cliCard.setWorking(cliIsWorking);updateCliProps();}});
  const cliColor = U.input({type:'color',value:'#e5bd7f'});
  const cliHighlightColor = U.input({type:'color',value:'#fff1d6'});
  const cliHighlightSize = U.input({type:'range',value:'160'}); cliHighlightSize.min='30'; cliHighlightSize.max='300'; cliHighlightSize.step='10';
  const cliDuration = U.input({type:'range',value:'4'}); cliDuration.min='1'; cliDuration.max='10'; cliDuration.step='.5';
  const cliProps = U.node('code','showcase-props');
  function updateCliProps() { cliProps.textContent=`cliCard({ working: ${cliIsWorking}, workingColor: '${cliColor.value}', workingHighlightColor: '${cliHighlightColor.value}', workingHighlightSize: ${cliHighlightSize.value}, workingDuration: ${cliDuration.value} })`; }
  cliColor.addEventListener('input',()=>{cliCard.setWorkingColor(cliColor.value);updateCliProps();});
  cliHighlightColor.addEventListener('input',()=>{cliCard.setWorkingHighlightColor(cliHighlightColor.value);updateCliProps();});
  for (const control of [cliHighlightSize,cliDuration]) control.addEventListener('input',()=>{cliCard.setWorkingAnimation({highlightSize:Number(cliHighlightSize.value),duration:Number(cliDuration.value)});updateCliProps();});
  updateCliProps();
  terminal.append(row(cliWorking.element,U.field({label:'기본 테두리',control:cliColor}),U.field({label:'이동 하이라이트',control:cliHighlightColor})),row(U.field({label:'하이라이트 범위',control:cliHighlightSize}),U.field({label:'이동 주기 · 초',control:cliDuration})),cliProps,cliCard.element);
  const fixedCliInput = U.node('textarea','ui-cli-card-demo'); fixedCliInput.readOnly = true;
  fixedCliInput.setAttribute('aria-label','고정 프리셋 CLI 예제'); fixedCliInput.value = cliInput.value;
  const fixedCliCard = U.cliCard({title:'CLI 카드 · 보라 / 민트 고정 프리셋',working:true,workingColor:'#bc85ff',workingHighlightColor:'#00ffbf',workingHighlightSize:280,workingDuration:3.8,onChange:writable=>{fixedCliInput.readOnly=!writable;if(writable)fixedCliInput.focus();}});
  fixedCliCard.element.style.height='220px'; fixedCliCard.element.style.marginBottom='16px'; fixedCliCard.host.append(fixedCliInput);
  terminal.append(U.node('h4','','고정 프리셋'),U.node('code','showcase-props',"cliCard({ working: true, workingColor: '#bc85ff', workingHighlightColor: '#00ffbf', workingHighlightSize: 280, workingDuration: 3.8 })"),fixedCliCard.element);
  const warmCliInput = U.node('textarea','ui-cli-card-demo'); warmCliInput.readOnly = true;
  warmCliInput.setAttribute('aria-label','오렌지 크림 고정 프리셋 CLI 예제'); warmCliInput.value = cliInput.value;
  const warmCliCard = U.cliCard({title:'CLI 카드 · 오렌지 / 크림 고정 프리셋',working:true,workingColor:'#ffa742',workingHighlightColor:'#fff8e0',workingHighlightSize:280,workingDuration:3.8,onChange:writable=>{warmCliInput.readOnly=!writable;if(writable)warmCliInput.focus();}});
  warmCliCard.element.style.height='220px'; warmCliCard.element.style.marginBottom='16px'; warmCliCard.host.append(warmCliInput);
  terminal.append(U.node('h4','','오렌지 / 크림 고정 프리셋'),U.node('code','showcase-props',"cliCard({ working: true, workingColor: '#ffa742', workingHighlightColor: '#fff8e0', workingHighlightSize: 280, workingDuration: 3.8 })"),warmCliCard.element);
  terminal.append(cli.element, row(U.button({ text: '출력 추가', icon: 'add', variant: 'ghost', onClick: () => cli.append('\n✓ ' + new Date().toLocaleTimeString('ko-KR') + ' · 결과를 공유했습니다.') }), U.button({ text: '비우기', variant: 'ghost', onClick: () => cli.clear() })));

  const iconSection = section('icons', '11 · SVG 아이콘', '동일한 크기와 테마 색상으로 표시합니다. 이름을 누르면 복사합니다.', 'icon(name) → 20px 장식 아이콘. 아이콘 전용 버튼에는 label을 지정합니다.');
  const iconGrid = U.node('div', 'showcase-icon-grid');
  U.icons.forEach(name => {
    const item = U.button({ variant: 'ghost', label: name + ' 이름 복사', onClick: async () => {
      try { await navigator.clipboard.writeText(name); notify(name + ' 복사됨'); } catch { U.toast({ title: '이름: ' + name, description: '클립보드를 사용할 수 없습니다.', variant: 'warning' }); }
    } }); item.classList.add('showcase-icon'); item.append(U.icon(name), U.node('code', '', name)); iconGrid.append(item);
  });
  iconSection.append(iconGrid);

  const states = section('states', '12 · 색상 / 상태 / 에이전트', '작업실과 같은 색상 토큰과 에이전트 카드로 상태를 비교합니다.', '공통 테마 변수 / agentCard(worker, index, labels)');
  const swatches = U.node('div', 'catalog-swatches');
  for (const token of ['bg', 'panel', 'line', 'text', 'muted', 'accent', 'green']) {
    const swatch = U.node('div', 'catalog-swatch swatch-' + token);
    swatch.append(U.node('span', 'swatch-color'), U.node('code', '', '--' + token)); swatches.append(swatch);
  }
  const labels = { planning: '계획 중', pending: '대기', starting: '준비 중', running: '작업 중', waiting: '응답 대기', completed: '완료', failed: '실패', stopped: '중단', blocked: '차단' };
  const badges = U.node('div', 'ui-layout ui-layout-row ui-gap-sm');
  Object.entries(labels).forEach(([status, label]) => { const badge = U.badge({text:label,status}); badges.append(badge); });
  const cards = U.node('div', 'agents');
  [{ id: 'coordinator', role: '코디네이터', status: 'running', output: '작업을 나누고 결과를 모으고 있습니다.' }, { id: 'sample-builder', role: '구현 에이전트', status: 'completed', output: '구현을 마쳤습니다. 결과를 공유했습니다.' }, { id: 'sample-reviewer', role: '리뷰 에이전트', kind: 'review', status: 'failed', error: '연결을 확인해주세요.' }].forEach((worker, index) => cards.append(window.RoomComponents.agentCard(worker, index, labels,style())));
  states.append(swatches, U.node('h4', '', '실행 상태'), badges, U.node('h4', '', '에이전트 카드'), cards, U.node('h4', '', '빈 리스트'), U.list());

  const pickers = section('pickers', '13 · 날짜 / 시간 선택', '직접 디자인한 달력과 시·분 팝오버. 범위 제한·비활성·값 지우기를 지원합니다.', 'datePicker({ value, min, max, disabled, placeholder, label, clearable, onChange })\ntimePicker({ value, min, max, minuteStep = 5, disabled, placeholder, label, clearable, onChange })\n→ { element, value, setValue, open, close, destroy }');
  const dateValue = U.node('p', 'ui-hint', '선택 날짜: 없음');
  const timeValue = U.node('p', 'ui-hint', '선택 시간: 09:00');
  const date = U.datePicker({ label: '작업 날짜', onChange: value => { dateValue.textContent = '선택 날짜: ' + (value || '없음'); } });
  const time = U.timePicker({ value: '09:00', label: '시작 시간', onChange: value => { timeValue.textContent = '선택 시간: ' + (value || '없음'); } });
  pickers.append(grid(U.container({ title: '날짜 선택', children: [date.element, dateValue] }), U.container({ title: '시간 선택 · 5분 간격', children: [time.element, timeValue] })));
  const rangeValue = U.node('p', 'ui-hint', '선택 기간: 없음');
  const range = U.datePicker({ mode: 'range', placeholder: '시작일 – 종료일', label: '작업 기간 선택', onChange: value => { rangeValue.textContent = value.start ? '선택 기간: ' + value.start + ' ~ ' + value.end : '선택 기간: 없음'; } });
  pickers.append(U.node('h4', '', '날짜 범위 선택'), grid(
    U.container({ title: '시작일 → 종료일', description: '두 번 클릭해 기간을 지정합니다. 종료일을 더 앞선 날로 고르면 자동 정렬합니다.', children: [range.element, rangeValue] }),
    U.container({ title: '선택 가능한 기간 제한', description: '2026년 10월 안에서 범위를 선택합니다.', children: [U.datePicker({ mode: 'range', value: { start: '2026-10-12', end: '2026-10-16' }, min: '2026-10-01', max: '2026-10-31', label: '10월 작업 기간 선택' }).element] })
  ));
  pickers.append(U.node('h4', '', '범위 제한과 비활성'), grid(
    U.container({ title: '2026년 10월만 선택', children: [U.datePicker({ value: '2026-10-21', min: '2026-10-01', max: '2026-10-31', label: '10월 날짜 선택', clearable: false }).element] }),
    U.container({ title: '업무 시간 · 15분 간격', children: [U.timePicker({ value: '09:00', min: '09:00', max: '18:00', minuteStep: 15, label: '업무 시간 선택' }).element] }),
    U.container({ title: '비활성 날짜', children: [U.datePicker({ disabled: true, placeholder: '날짜를 선택할 수 없습니다' }).element] }),
    U.container({ title: '비활성 시간', children: [U.timePicker({ disabled: true, placeholder: '시간을 선택할 수 없습니다' }).element] })
  ));
};
