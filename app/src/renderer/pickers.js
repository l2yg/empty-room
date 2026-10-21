(() => {
  const U = window.RoomUI;
  let sequence = 0;
  const pad = value => String(value).padStart(2, '0');
  function revealSelectedTimes(panel) {
    if (!panel.matches(':popover-open')) return;
    panel.querySelectorAll('.ui-time-option[aria-selected=true]').forEach(option => {
      const list = option.parentElement;
      const bounds = list.getBoundingClientRect();
      const item = option.getBoundingClientRect();
      const top = bounds.top + list.clientTop;
      const bottom = top + list.clientHeight;
      if (item.top < top) list.scrollTop += item.top - top;
      else if (item.bottom > bottom) list.scrollTop += item.bottom - bottom;
    });
  }
  function popup({ variant, glass, label, disabled, placeholder, width = 300, onOpen }) {
    const element = U.node('div', 'ui-picker');
    const trigger = U.button({ disabled, label }); trigger.classList.add('ui-select-trigger');
    const caption = U.node('span', '', placeholder); trigger.append(caption, U.icon('expand_more'));
    const panel = U.node('div', 'ui-picker-popover'); panel.popover = 'auto'; panel.id = 'ui-picker-' + ++sequence;
    U.appearance(trigger, { variant, glass }); U.appearance(panel, { variant, glass });
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', label);
    trigger.setAttribute('aria-haspopup', 'dialog'); trigger.setAttribute('aria-controls', panel.id); trigger.setAttribute('aria-expanded', 'false');
    function place() {
      const rect = trigger.getBoundingClientRect();
      const actualWidth = Math.min(width, window.innerWidth - 24);
      panel.style.width = actualWidth + 'px';
      panel.style.left = Math.max(12, Math.min(rect.left, window.innerWidth - actualWidth - 12)) + 'px';
      const below = window.innerHeight - rect.bottom - 12;
      const above = below < Math.min(panel.scrollHeight || 360, 360) && rect.top > below;
      panel.style.top = above ? 'auto' : rect.bottom + 6 + 'px';
      panel.style.bottom = above ? window.innerHeight - rect.top + 6 + 'px' : 'auto';
      panel.style.maxHeight = Math.max(80, above ? rect.top - 12 : below) + 'px';
    }
    function close(restore = false) { if (panel.matches(':popover-open')) panel.hidePopover(); if (restore) trigger.focus({ preventScroll: true }); }
    function open() {
      if (disabled) return;
      onOpen?.(); place(); panel.showPopover(); place();
      revealSelectedTimes(panel);
      (panel.querySelector('[data-initial]:not(:disabled)') || panel.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
    }
    trigger.onclick = () => panel.matches(':popover-open') ? close() : open();
    trigger.onkeydown = event => { if (event.key === 'ArrowDown') { event.preventDefault(); open(); } };
    panel.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); } };
    const reposition = () => { if (panel.matches(':popover-open')) place(); };
    panel.addEventListener('toggle', () => {
      const opened = panel.matches(':popover-open'); trigger.setAttribute('aria-expanded', String(opened));
      if (opened) { window.addEventListener('scroll', reposition, true); window.addEventListener('resize', reposition); }
      else { window.removeEventListener('scroll', reposition, true); window.removeEventListener('resize', reposition); }
    });
    element.append(trigger, panel);
    return { element, trigger, panel, caption, open, close, destroy() { close(); window.removeEventListener('scroll', reposition, true); window.removeEventListener('resize', reposition); element.remove(); } };
  }
  function localDate(year, month, day) {
    const result = new Date(0); result.setHours(12, 0, 0, 0); result.setFullYear(year, month, day); return result;
  }
  const dateKey = date => String(date.getFullYear()).padStart(4, '0') + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  function parseDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split('-').map(Number);
    const date = localDate(year, month - 1, day);
    return year > 0 && dateKey(date) === value ? date : null;
  }
  function datePicker({ variant, glass, mode = 'single', value = '', min = '', max = '', disabled = false, placeholder = '날짜 선택', label = '날짜 선택', clearable = true, onChange } = {}) {
    if (!['single', 'range'].includes(mode)) throw new RangeError('날짜 선택 모드를 확인해주세요.');
    const range = mode === 'range';
    if ((min && !parseDate(min)) || (max && !parseDate(max)) || (min && max && min > max)) throw new RangeError('날짜 범위를 확인해주세요.');
    const allowed = key => !!parseDate(key) && (!min || key >= min) && (!max || key <= max);
    function normalize(next) {
      if (!range) { if (next && !allowed(next)) throw new RangeError('선택 날짜가 올바르지 않습니다.'); return next || ''; }
      if (!next || next.start === '' && next.end === '') return { start: '', end: '' };
      if (typeof next !== 'object' || !allowed(next.start) || !allowed(next.end) || next.start > next.end) throw new RangeError('시작일과 종료일을 확인해주세요.');
      return { start: next.start, end: next.end };
    }
    let selected = normalize(value), pendingStart = '', preview = '';
    const selectedStart = () => range ? selected.start : selected;
    let cursor = selectedStart() || dateKey(new Date());
    const clamp = key => min && key < min ? min : max && key > max ? max : key;
    cursor = clamp(cursor);
    let month = parseDate(cursor);
    const view = popup({ variant, glass, label, disabled, placeholder, onOpen() { pendingStart = ''; preview = ''; cursor = selectedStart() || clamp(dateKey(new Date())); month = parseDate(cursor); render(); } });
    function update() {
      view.caption.textContent = selectedStart() ? range ? selected.start.replaceAll('-', '.') + ' – ' + selected.end.replaceAll('-', '.') : selected.replaceAll('-', '.') : placeholder;
      view.trigger.dataset.placeholder = String(!selectedStart());
    }
    function choose(key) {
      if (range && key && !pendingStart) {
        pendingStart = key; preview = key; cursor = key; month = parseDate(key); render();
        view.panel.querySelector('[data-date="' + key + '"]')?.focus({ preventScroll: true });
        return;
      }
      selected = range ? key ? { start: key < pendingStart ? key : pendingStart, end: key < pendingStart ? pendingStart : key } : { start: '', end: '' } : key;
      pendingStart = ''; preview = ''; cursor = selectedStart() || clamp(dateKey(new Date()));
      update(); view.close(true); onChange?.(range ? { ...selected } : selected);
    }
    function paintRange() {
      if (!range) return;
      const start = pendingStart || selected.start;
      const end = pendingStart ? preview || pendingStart : selected.end;
      const from = start < end ? start : end, to = start < end ? end : start;
      view.panel.querySelectorAll('[data-date]').forEach(control => {
        const key = control.dataset.date;
        const inside = !!start && key >= from && key <= to;
        control.parentElement.setAttribute('aria-selected', String(inside));
        control.dataset.range = inside ? key === from && key === to ? 'single' : key === from ? 'start' : key === to ? 'end' : 'inside' : '';
        control.dataset.preview = String(!!pendingStart);
      });
    }
    function moveCursor(key) {
      key = clamp(key);
      if (!allowed(key)) return;
      cursor = key; month = parseDate(key); if (pendingStart) preview = key; render();
      view.panel.querySelector('[data-date="' + key + '"]')?.focus({ preventScroll: true });
    }
    function render() {
      view.panel.replaceChildren();
      const year = month.getFullYear(), index = month.getMonth();
      const first = localDate(year, index, 1), last = localDate(year, index + 1, 0);
      const header = U.node('header', 'ui-calendar-header');
      const previous = U.button({ text: '‹', size: 'icon', variant: 'ghost', label: '이전 달', disabled: year <= 1 && index === 0 || !!min && dateKey(first) <= min, onClick: () => moveCursor(dateKey(localDate(year, index - 1, 1))) });
      const next = U.button({ text: '›', size: 'icon', variant: 'ghost', label: '다음 달', disabled: year >= 9999 && index === 11 || !!max && dateKey(last) >= max, onClick: () => moveCursor(dateKey(localDate(year, index + 1, 1))) });
      const heading = U.node('strong', '', year + '년 ' + (index + 1) + '월'); heading.setAttribute('aria-live', 'polite');
      header.append(previous, heading, next);
      const table = U.node('table', 'ui-calendar'); table.setAttribute('role', 'grid'); table.setAttribute('aria-label', year + '년 ' + (index + 1) + '월');
      if (range) table.setAttribute('aria-multiselectable', 'true');
      const head = U.node('thead'), weekdays = U.node('tr');
      ['일', '월', '화', '수', '목', '금', '토'].forEach(day => { const th = U.node('th', '', day); th.scope = 'col'; weekdays.append(th); }); head.append(weekdays);
      const body = U.node('tbody'), today = dateKey(new Date());
      for (let row = 0; row < 6; row++) {
        const tr = U.node('tr');
        for (let column = 0; column < 7; column++) {
          const day = localDate(year, index, 1 - first.getDay() + row * 7 + column), key = dateKey(day);
          const cell = U.node('td'); cell.setAttribute('role', 'gridcell'); cell.setAttribute('aria-selected', String(key === selected));
          const control = U.button({ text: String(day.getDate()), variant: 'ghost', disabled: !allowed(key), onClick: () => choose(key) });
          control.className = 'ui-calendar-day'; control.dataset.date = key; control.dataset.outside = String(day.getMonth() !== index); control.tabIndex = key === cursor ? 0 : -1;
          control.setAttribute('aria-label', day.getFullYear() + '년 ' + (day.getMonth() + 1) + '월 ' + day.getDate() + '일');
          if (range) control.onpointerenter = () => { if (pendingStart && allowed(key)) { preview = key; paintRange(); } };
          if (key === today) control.setAttribute('aria-current', 'date');
          if (key === cursor) control.dataset.initial = '';
          control.onkeydown = event => {
            const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -day.getDay(), End: 6 - day.getDay() };
            if (event.key in offsets) { event.preventDefault(); moveCursor(dateKey(localDate(day.getFullYear(), day.getMonth(), day.getDate() + offsets[event.key]))); }
            else if (event.key === 'PageUp' || event.key === 'PageDown') {
              event.preventDefault();
              const target = localDate(day.getFullYear(), day.getMonth() + (event.key === 'PageDown' ? 1 : -1), 1);
              moveCursor(dateKey(localDate(target.getFullYear(), target.getMonth(), Math.min(day.getDate(), localDate(target.getFullYear(), target.getMonth() + 1, 0).getDate()))));
            }
          };
          cell.append(control); tr.append(cell);
        }
        body.append(tr);
      }
      table.append(head, body);
      const footer = U.node('footer', 'ui-picker-footer');
      footer.append(U.button({ text: '오늘', size: 'sm', variant: 'ghost', disabled: !allowed(today), onClick: () => choose(today) }));
      if (clearable) footer.append(U.button({ text: '지우기', size: 'sm', variant: 'ghost', disabled: !selectedStart() && !pendingStart, onClick: () => choose('') }));
      view.panel.append(header);
      if (range) { const hint = U.node('p', 'ui-range-hint', pendingStart ? pendingStart.replaceAll('-', '.') + '부터 · 종료일을 선택하세요.' : '시작일을 선택하세요.'); hint.setAttribute('aria-live', 'polite'); view.panel.append(hint); }
      view.panel.append(table, footer); paintRange();
    }
    update();
    return { element: view.element, get value() { return range ? { ...selected } : selected; }, setValue(next) { selected = normalize(next); pendingStart = ''; preview = ''; cursor = selectedStart() || clamp(dateKey(new Date())); month = parseDate(cursor); update(); render(); }, open: view.open, close: view.close, destroy: view.destroy };
  }
  function timeNumber(value) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : null; }
  const timeKey = value => pad(Math.floor(value / 60)) + ':' + pad(value % 60);
  function timePicker({ variant, glass, value = '', min = '00:00', max = '23:59', minuteStep = 5, disabled = false, placeholder = '시간 선택', label = '시간 선택', clearable = true, onChange } = {}) {
    const lower = timeNumber(min), upper = timeNumber(max);
    if (lower === null || upper === null || lower > upper || !Number.isInteger(minuteStep) || minuteStep < 1 || minuteStep > 30 || 60 % minuteStep !== 0) throw new RangeError('시간 범위와 분 간격을 확인해주세요.');
    const available = Array.from({ length: 1440 / minuteStep }, (_, index) => index * minuteStep).filter(time => time >= lower && time <= upper);
    if (!available.length) throw new RangeError('선택 가능한 시간이 없습니다.');
    const allowed = next => available.includes(timeNumber(next));
    if (value && !allowed(value)) throw new RangeError('선택 시간이 범위 또는 분 간격과 맞지 않습니다.');
    let selected = value, draft = timeNumber(value) ?? available[0];
    const view = popup({ variant, glass, label, disabled, placeholder, width: 280, onOpen() { draft = timeNumber(selected) ?? available[0]; render(); } });
    function update() { view.caption.textContent = selected || placeholder; view.trigger.dataset.placeholder = String(!selected); }
    function choose(next) { selected = next; update(); view.close(true); onChange?.(next); }
    function render(focusType, focusValue) {
      const scrollPositions = [...view.panel.querySelectorAll('.ui-time-list')].map(list => list.scrollTop);
      view.panel.replaceChildren();
      const heading = U.node('div', 'ui-time-heading', '시간 선택 · 24시간');
      const columns = U.node('div', 'ui-time-columns');
      for (const type of ['hour', 'minute']) {
        const column = U.node('div', 'ui-time-column'); column.append(U.node('span', 'ui-label', type === 'hour' ? '시' : '분'));
        const list = U.node('div', 'ui-time-list'); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', type === 'hour' ? '시 선택' : '분 선택');
        const current = type === 'hour' ? Math.floor(draft / 60) : draft % 60;
        const values = Array.from({ length: type === 'hour' ? 24 : 60 / minuteStep }, (_, index) => type === 'hour' ? index : index * minuteStep);
        const buttons = [];
        values.forEach(number => {
          const candidates = type === 'hour' ? available.filter(time => Math.floor(time / 60) === number) : [Math.floor(draft / 60) * 60 + number].filter(time => available.includes(time));
          const option = U.button({ text: pad(number), disabled: !candidates.length, variant: 'ghost', onClick: () => {
            draft = type === 'hour' ? candidates.reduce((best, time) => Math.abs(time % 60 - draft % 60) < Math.abs(best % 60 - draft % 60) ? time : best, candidates[0]) : candidates[0];
            render(type, number);
          } });
          option.className = 'ui-time-option'; option.setAttribute('role', 'option'); option.setAttribute('aria-selected', String(number === current)); option.tabIndex = number === current ? 0 : -1;
          option.dataset.type = type; option.dataset.number = String(number);
          if (number === current && type === 'hour') option.dataset.initial = '';
          option.onkeydown = event => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault(); const enabled = buttons.filter(button => !button.disabled); let index = enabled.indexOf(option);
            index = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
            enabled[index].click();
          };
          buttons.push(option); list.append(option);
        });
        column.append(list); columns.append(column);
      }
      const footer = U.node('footer', 'ui-picker-footer');
      if (clearable) footer.append(U.button({ text: '지우기', variant: 'ghost', size: 'sm', disabled: !selected, onClick: () => choose('') }));
      footer.append(U.button({ text: timeKey(draft) + ' 선택', variant: 'primary', size: 'sm', onClick: () => choose(timeKey(draft)) }));
      view.panel.append(heading, columns, footer);
      view.panel.querySelectorAll('.ui-time-list').forEach((list, index) => { list.scrollTop = scrollPositions[index] || 0; });
      revealSelectedTimes(view.panel);
      if (focusType) view.panel.querySelector('[data-type="' + focusType + '"][data-number="' + focusValue + '"]')?.focus({ preventScroll: true });
    }
    update();
    return { element: view.element, get value() { return selected; }, setValue(next) { if (next && !allowed(next)) throw new RangeError('선택 시간이 올바르지 않습니다.'); selected = next; draft = timeNumber(next) ?? available[0]; update(); render(); }, open: view.open, close: view.close, destroy: view.destroy };
  }
  Object.assign(U, { datePicker, timePicker });
})();
