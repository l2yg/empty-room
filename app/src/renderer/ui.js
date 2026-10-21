window.RoomUI = (() => {
  let sequence = 0;
  const icons = ['add', 'close', 'check', 'expand_more', 'search', 'info', 'error', 'warning', 'terminal', 'folder', 'content_copy', 'settings', 'arrow_forward', 'refresh', 'dark_mode', 'light_mode'];
  const positions = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
  function motion(element, keyframes, speed = 'normal') {
    if (!element.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
    const styles = getComputedStyle(element);
    const duration = parseFloat(styles.getPropertyValue('--ui-motion-' + speed)) || 180;
    const animation = element.animate(keyframes, { duration, easing: styles.getPropertyValue('--ui-ease').trim() || 'ease-out', fill: 'both' });
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const finish = () => { if (preference.matches) animation.finish(); };
    preference.addEventListener('change', finish);
    return animation.finished.catch(() => {}).finally(() => { preference.removeEventListener('change', finish); animation.cancel(); });
  }
  function node(tag, className, text) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
  }
  function icon(name) {
    if (!icons.includes(name)) throw new Error('알 수 없는 아이콘: ' + name);
    const image = node('span', 'ui-icon ui-icon-' + name);
    image.setAttribute('aria-hidden', 'true');
    return image;
  }
  function button({ text = '', variant = 'secondary', size = 'md', icon: name, disabled = false, loading = false, onClick, label } = {}) {
    const result = node('button', 'ui-button ui-button-' + variant + ' ui-size-' + size);
    result.type = 'button'; result.disabled = disabled || loading;
    if (name) result.append(icon(name));
    if (loading) { result.append(node('span', 'ui-spinner')); result.setAttribute('aria-busy', 'true'); }
    if (text) result.append(node('span', '', text));
    if (label) { result.setAttribute('aria-label', label); result.title = label; }
    if (onClick) result.onclick = onClick;
    return result;
  }
  function input({ type = 'text', value = '', placeholder = '', disabled = false, readOnly = false, invalid = false, rows = 3, onChange, min, max, step, accept } = {}) {
    const result = node(type === 'textarea' ? 'textarea' : 'input', 'ui-input');
    if (type !== 'textarea') result.type = type;
    else result.rows = rows;
    if (type !== 'file') result.value = value;
    result.placeholder = placeholder; result.disabled = disabled; result.readOnly = readOnly;
    if (invalid) result.setAttribute('aria-invalid', 'true');
    for (const [key, val] of Object.entries({ min, max, step, accept })) if (val !== undefined) result.setAttribute(key, val);
    if (onChange) result.oninput = () => onChange(result.value);
    return result;
  }
  function field({ label, control, hint, error } = {}) {
    const result = node('div', 'ui-field');
    const id = control.id || 'ui-field-' + ++sequence;
    control.id = id;
    const caption = node('label', 'ui-label', label); caption.htmlFor = id;
    result.append(caption, control);
    if (error || hint) {
      const description = node('span', error ? 'ui-field-error' : 'ui-hint', error || hint);
      description.id = id + '-description'; control.setAttribute('aria-describedby', description.id);
      if (error) control.setAttribute('aria-invalid', 'true');
      result.append(description);
    }
    return result;
  }
  function choice({ type = 'checkbox', label, checked = false, disabled = false, indeterminate = false, name, value, onChange } = {}) {
    const result = node('label', 'ui-choice');
    const control = node('input'); control.type = type;
    control.checked = checked; control.disabled = disabled; control.indeterminate = indeterminate;
    if (name) control.name = name;
    if (value !== undefined) control.value = value;
    if (onChange) control.onchange = () => onChange(control.checked, control.value);
    result.append(control, node('span', '', label));
    return result;
  }
  function select({ options = [], value, placeholder = '선택하세요', disabled = false, label = '항목 선택', onChange } = {}) {
    const root = node('div', 'ui-select');
    const trigger = button({ label, disabled }); trigger.classList.add('ui-select-trigger');
    trigger.setAttribute('role', 'combobox'); trigger.setAttribute('aria-haspopup', 'listbox'); trigger.setAttribute('aria-expanded', 'false');
    const caption = node('span'); trigger.append(caption, icon('expand_more'));
    const popup = node('div', 'ui-select-popover'); popup.popover = 'auto';
    popup.id = 'ui-options-' + ++sequence; popup.setAttribute('role', 'listbox'); popup.setAttribute('aria-label', label);
    trigger.setAttribute('aria-controls', popup.id);
    let selected = value, active = -1, buffer = '', typedAt = 0;
    const enabled = () => items.filter(item => !item.disabled);
    function update() {
      const found = options.find(option => option.value === selected);
      caption.textContent = found ? found.label : placeholder;
      trigger.dataset.placeholder = String(!found);
      items.forEach((item, index) => item.setAttribute('aria-selected', String(options[index].value === selected)));
    }
    function focus(index) {
      active = index;
      items.forEach((item, i) => { item.tabIndex = i === index ? 0 : -1; });
      items[index]?.focus();
    }
    function place() {
      const rect = trigger.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const above = spaceBelow < 160 && rect.top > spaceBelow;
      popup.style.width = Math.min(Math.max(rect.width, 180), window.innerWidth - 24) + 'px';
      popup.style.left = Math.max(12, Math.min(rect.left, window.innerWidth - parseFloat(popup.style.width) - 12)) + 'px';
      popup.style.maxHeight = Math.min(280, Math.max(80, above ? rect.top - 12 : spaceBelow)) + 'px';
      popup.style.top = above ? 'auto' : rect.bottom + 6 + 'px';
      popup.style.bottom = above ? window.innerHeight - rect.top + 6 + 'px' : 'auto';
    }
    function close() { if (popup.matches(':popover-open')) popup.hidePopover(); }
    function open(edge) {
      if (disabled || !enabled().length) return;
      place(); popup.showPopover();
      const selectedIndex = options.findIndex(option => option.value === selected && !option.disabled);
      focus(edge === 'last' ? items.indexOf(enabled().at(-1)) : edge === 'first' ? items.indexOf(enabled()[0]) : selectedIndex >= 0 ? selectedIndex : items.indexOf(enabled()[0]));
    }
    const items = options.map(option => {
      const item = button({ text: option.label, disabled: option.disabled, onClick: () => {
        selected = option.value; update(); close(); trigger.focus(); onChange?.(selected);
      } });
      item.className = 'ui-select-option'; item.tabIndex = -1; item.setAttribute('role', 'option');
      popup.append(item); return item;
    });
    trigger.onclick = () => popup.matches(':popover-open') ? close() : open();
    trigger.onkeydown = event => {
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) { event.preventDefault(); open(event.key === 'End' ? 'last' : event.key === 'Home' ? 'first' : undefined); }
    };
    popup.onkeydown = event => {
      const available = enabled();
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        let index = available.indexOf(items[active]);
        index = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + available.length) % available.length;
        focus(items.indexOf(available[index]));
      } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); trigger.focus(); }
      else if (event.key === 'Tab') { close(); trigger.focus(); }
      else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && event.key !== ' ') {
        event.preventDefault(); buffer = Date.now() - typedAt > 700 ? event.key : buffer + event.key; typedAt = Date.now();
        const found = available.find(item => item.textContent.toLocaleLowerCase().startsWith(buffer.toLocaleLowerCase()));
        if (found) focus(items.indexOf(found));
      }
    };
    const reposition = () => { if (popup.matches(':popover-open')) place(); };
    popup.addEventListener('toggle', () => {
      const opened = popup.matches(':popover-open');
      trigger.setAttribute('aria-expanded', String(opened));
      if (opened) { window.addEventListener('scroll', reposition, true); window.addEventListener('resize', reposition); }
      else { window.removeEventListener('scroll', reposition, true); window.removeEventListener('resize', reposition); }
    });
    root.append(trigger, popup); update();
    const observer = new ResizeObserver(() => { if (popup.matches(':popover-open')) place(); }); observer.observe(trigger);
    root.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
    return { element: root, get value() { return selected; }, setValue(next) { selected = next; update(); }, close, destroy() { close(); window.removeEventListener('scroll', reposition, true); window.removeEventListener('resize', reposition); observer.disconnect(); root.remove(); } };
  }
  function modal({ title = '', description = '', content, footer, footerFixed = true, dim = true, closeOnDim = true, closeOnEscape = true, onClose } = {}) {
    const dialog = node('dialog', 'ui-modal'); dialog.dataset.dim = String(dim);
    dialog.dataset.footerFixed = String(footerFixed);
    const headingId = 'ui-modal-' + ++sequence;
    dialog.setAttribute('aria-labelledby', headingId);
    const header = node('header', 'ui-modal-header');
    const heading = node('h2', '', title); heading.id = headingId;
    let closing = false;
    async function close() {
      if (!dialog.open || closing) return;
      closing = true; down = null; dialog.dataset.closing = 'true';
      await motion(dialog, [{ opacity: 1, transform: 'translateY(0) scale(1)' }, { opacity: 0, transform: 'translateY(8px) scale(.98)' }], 'fast');
      dialog.close();
    }
    const closeButton = button({ icon: 'close', variant: 'ghost', size: 'icon', label: '닫기', onClick: close });
    header.append(heading, closeButton); dialog.append(header);
    const scroll = node('div', 'ui-modal-scroll');
    const body = node('div', 'ui-modal-body');
    if (description) { const text = node('p', 'ui-hint', description); text.id = headingId + '-description'; dialog.setAttribute('aria-describedby', text.id); body.append(text); }
    if (content) body.append(content);
    scroll.append(body); dialog.append(scroll);
    if (footer) { const area = node('footer', 'ui-modal-footer'); area.append(footer); (footerFixed ? dialog : scroll).append(area); }
    let down = null, opener;
    const outside = event => {
      const rect = dialog.getBoundingClientRect();
      return event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
    };
    dialog.addEventListener('pointerdown', event => { down = event.isPrimary && event.button === 0 && outside(event) ? event.pointerId : null; });
    dialog.addEventListener('pointerup', event => {
      const dismiss = down === event.pointerId && outside(event); down = null;
      if (closeOnDim && dismiss) close();
    });
    dialog.addEventListener('pointercancel', () => { down = null; });
    dialog.addEventListener('cancel', event => { event.preventDefault(); if (closeOnEscape) close(); });
    dialog.addEventListener('close', () => {
      down = null; dialog.remove();
      if (!document.querySelector('.ui-modal[open]')) document.documentElement.style.removeProperty('--ui-scrollbar-gap');
      document.dispatchEvent(new Event('room:modal-change'));
      closing = false; delete dialog.dataset.closing;
      opener?.focus({ preventScroll: true }); onClose?.();
    });
    return { element: dialog, open() {
      if (dialog.open || closing) return;
      if (!document.querySelector('.ui-modal[open]')) {
        const scrollbarWidth = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
        document.documentElement.style.setProperty('--ui-scrollbar-gap', scrollbarWidth + 'px');
      }
      opener = document.activeElement; document.body.append(dialog); dialog.showModal();
      document.dispatchEvent(new Event('room:modal-change'));
    }, close };
  }
  const toastRegions = new Map();
  function toast({ title = '', description = '', variant = 'info', position = 'bottom-right', duration = 4500, action, dismissible = true } = {}) {
    position = ({ 'center-top': 'top-center', 'center-bottom': 'bottom-center' })[position] || position;
    if (!positions.includes(position)) position = 'bottom-right';
    let region = toastRegions.get(position);
    if (!region) {
      region = node('div', 'ui-toasts'); region.dataset.position = position; region.setAttribute('aria-label', '알림');
      document.body.append(region); toastRegions.set(position, region);
    }
    const item = node('div', 'ui-toast'); item.dataset.variant = variant;
    item.setAttribute('role', variant === 'error' ? 'alert' : 'status'); item.setAttribute('aria-atomic', 'true');
    item.append(icon(({ success: 'check', error: 'error', warning: 'warning' })[variant] || 'info'));
    const text = node('div', 'ui-toast-copy'); text.append(node('strong', '', title));
    if (description) text.append(node('p', '', description));
    item.append(text);
    let timer, remaining = duration, started, dismissing = false;
    const dismiss = async () => {
      if (dismissing) return;
      dismissing = true; clearTimeout(timer); item.dataset.closing = 'true';
      const focused = item.contains(document.activeElement);
      item.inert = true;
      if (focused) document.activeElement.blur();
      await motion(item, [{ opacity: 1, transform: 'translateY(0) scale(1)' }, { opacity: 0, transform: 'translateY(6px) scale(.97)' }], 'fast');
      item.remove();
    };
    if (action) item.append(button({ text: action.label, variant: 'ghost', onClick: () => { action.onClick?.(); dismiss(); } }));
    if (dismissible) item.append(button({ icon: 'close', size: 'icon', variant: 'ghost', label: '알림 닫기', onClick: dismiss }));
    const pause = () => { clearTimeout(timer); remaining = Math.max(0, remaining - (Date.now() - started)); };
    const resume = () => { clearTimeout(timer); if (!dismissing && duration > 0 && !item.matches(':hover') && !item.contains(document.activeElement)) { started = Date.now(); timer = setTimeout(dismiss, remaining); } };
    item.onmouseenter = pause; item.onmouseleave = resume; item.onfocusin = pause; item.onfocusout = () => queueMicrotask(resume);
    region.append(item); resume();
    item.addEventListener('room:dismiss', dismiss);
    const visible = [...region.children].filter(node => node.dataset.closing !== 'true');
    while (visible.length > 4) visible.shift().dispatchEvent(new Event('room:dismiss'));
    return { element: item, dismiss };
  }
  function container({ title, description, children = [], variant = 'default' } = {}) {
    const result = node('section', 'ui-container ui-container-' + variant);
    if (title) result.append(node('h3', '', title));
    if (description) result.append(node('p', 'ui-hint', description));
    result.append(...children); return result;
  }
  function layout({ children = [], direction = 'row', columns = 2, gap = 'md' } = {}) {
    const result = node('div', 'ui-layout ui-layout-' + direction + ' ui-gap-' + gap);
    if (direction === 'grid') result.dataset.columns = String(columns);
    result.append(...children); return result;
  }
  function list({ items = [], onSelect } = {}) {
    const result = node('ul', 'ui-list');
    items.forEach(item => {
      const li = node('li');
      const row = onSelect ? button({ variant: 'ghost', onClick: () => onSelect(item) }) : node('div'); row.classList.add('ui-list-row');
      if (item.icon) row.append(icon(item.icon));
      const text = node('span', 'ui-list-copy'); text.append(node('strong', '', item.title));
      if (item.description) text.append(node('small', '', item.description));
      row.append(text); if (item.meta) row.append(node('span', 'ui-hint', item.meta));
      li.append(row); result.append(li);
    });
    if (!items.length) result.append(node('li', 'ui-empty', '표시할 항목이 없습니다.'));
    return result;
  }
  function table({ caption = '작업 목록', columns = [], rows = [], emptyText = '표시할 데이터가 없습니다.' } = {}) {
    const wrap = node('div', 'ui-table-scroll'); const result = node('table', 'ui-table');
    result.append(node('caption', 'sr-only', caption));
    const head = node('thead'), tr = node('tr');
    columns.forEach(column => { const th = node('th', '', column.label); th.scope = 'col'; tr.append(th); }); head.append(tr);
    const body = node('tbody');
    rows.forEach(row => { const line = node('tr'); columns.forEach(column => { const cell = node('td'); const value = column.render ? column.render(row[column.key], row) : row[column.key]; cell.append(value instanceof Node ? value : document.createTextNode(String(value ?? ''))); line.append(cell); }); body.append(line); });
    if (!rows.length) { const line = node('tr'), cell = node('td', 'ui-empty', emptyText); cell.colSpan = Math.max(1, columns.length); line.append(cell); body.append(line); }
    result.append(head, body); wrap.append(result); return wrap;
  }
  function tabs({ items = [], value, label = '탭 선택', onChange } = {}) {
    const root = node('div', 'ui-tabs'), bar = node('div', 'ui-tabbar'); bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label', label);
    const base = 'ui-tabs-' + ++sequence, selected = value || items.find(item => !item.disabled)?.value;
    const panels = [], buttons = [];
    let activation = 0;
    async function activate(index) {
      const version = ++activation;
      const current = panels.find(panel => !panel.hidden);
      panels.forEach(panel => panel.getAnimations().forEach(animation => animation.cancel()));
      buttons.forEach((button, i) => { button.setAttribute('aria-selected', String(index === i)); button.tabIndex = index === i ? 0 : -1; });
      if (current && current !== panels[index] && root.isConnected) {
        await motion(current, [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-3px)' }], 'fast');
      }
      if (version !== activation) return;
      panels.forEach((panel, i) => { panel.hidden = index !== i; });
      onChange?.(items[index].value);
    }
    items.forEach((item, index) => {
      const control = button({ text: item.label, disabled: item.disabled }); control.className = 'ui-tab'; control.id = base + '-tab-' + index; control.setAttribute('role', 'tab');
      const panel = node('div', 'ui-tabpanel'); panel.hidden = true; panel.id = base + '-panel-' + index; panel.tabIndex = 0; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', control.id); control.setAttribute('aria-controls', panel.id);
      if (item.content) panel.append(item.content);
      control.onclick = () => activate(index);
      control.onkeydown = event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault(); const enabled = buttons.filter(button => !button.disabled); let i = enabled.indexOf(control);
        i = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length;
        const next = enabled[i]; activate(buttons.indexOf(next)); next.focus();
      };
      buttons.push(control); panels.push(panel); bar.append(control);
    });
    root.append(bar, ...panels);
    const index = items.findIndex(item => item.value === selected && !item.disabled);
    if (index >= 0) activate(index);
    return root;
  }
  function cli({ title = 'Agent terminal', lines = [], status = '읽기 전용 미리보기' } = {}) {
    const root = node('section', 'ui-cli'); const header = node('header');
    header.append(icon('terminal'), node('strong', '', title), node('span', 'ui-hint', status));
    const output = node('pre', 'ui-cli-output'); output.tabIndex = 0; output.setAttribute('aria-label', title + ' 출력');
    output.textContent = lines.join('\n'); root.append(header, output);
    return { element: root, append(text) { output.append(document.createTextNode(text)); output.scrollTop = output.scrollHeight; }, clear() { output.textContent = ''; } };
  }
  return { node, icon, icons, positions, motion, button, input, field, choice, select, modal, toast, container, layout, list, table, tabs, cli };
})();
