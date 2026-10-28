window.RoomUI = (() => {
  let sequence = 0;
  const icons = ['add', 'close', 'check', 'expand_more', 'search', 'info', 'error', 'warning', 'terminal', 'folder', 'content_copy', 'settings', 'arrow_forward', 'refresh', 'dark_mode', 'light_mode', 'groups', 'person', 'openai', 'lock', 'language'];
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
  function loading({ text = '불러오는 중…', compact = false, variant, glass } = {}) {
    const root = node(compact ? 'span' : 'div', 'ui-loading' + (compact ? ' is-compact' : ''));
    root.setAttribute('role', 'status'); root.setAttribute('aria-live', 'polite');
    const heading = node('span', 'ui-loading-heading'), spinner = node('span', 'ui-spinner');
    spinner.setAttribute('aria-hidden', 'true'); heading.append(spinner, node('span', '', text)); root.append(heading);
    if (!compact) {
      const lines = node('div', 'ui-loading-lines'); lines.setAttribute('aria-hidden', 'true');
      lines.append(node('span'), node('span'), node('span')); root.append(lines);
    }
    return appearance(root,{variant,glass});
  }
  function appearance(element, { variant, glass = {} } = {}) {
    if (variant !== 'glass') return element;
    element.classList.add('ui-glass');
    if (glass.color !== undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(glass.color)) throw new RangeError('유리 색상은 HEX 형식으로 지정해주세요.');
      element.style.setProperty('--glass-color', glass.color);
    }
    if (glass.opacity !== undefined) {
      if (!Number.isFinite(glass.opacity) || glass.opacity < 0 || glass.opacity > 1) throw new RangeError('유리 불투명도는 0~1로 지정해주세요.');
      element.style.setProperty('--glass-opacity', glass.opacity);
    }
    if (glass.blur !== undefined) {
      if (!Number.isFinite(glass.blur) || glass.blur < 0 || glass.blur > 40) throw new RangeError('유리 흐림은 0~40으로 지정해주세요.');
      element.style.setProperty('--glass-blur', glass.blur + 'px');
    }
    if (glass.textColor !== undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(glass.textColor)) throw new RangeError('유리 문자 색상은 HEX 형식으로 지정해주세요.');
      element.style.setProperty('--glass-ink', glass.textColor);
    }
    return element;
  }
  function icon(name, { variant, glass } = {}) {
    if (!icons.includes(name)) throw new Error('알 수 없는 아이콘: ' + name);
    const image = node('span', 'ui-icon ui-icon-' + name);
    image.setAttribute('aria-hidden', 'true');
    return appearance(image, { variant, glass });
  }
  function button({ text = '', variant = 'secondary', glass, size = 'md', icon: name, iconPosition = 'start', disabled = false, loading = false, onClick, label } = {}) {
    const result = node('button', 'ui-button ui-button-' + variant + ' ui-size-' + size);
    result.type = 'button'; result.disabled = disabled || loading;
    if (name && iconPosition !== 'end') result.append(icon(name));
    if (loading) { result.append(node('span', 'ui-spinner')); result.setAttribute('aria-busy', 'true'); }
    if (text) result.append(node('span', '', text));
    if (name && iconPosition === 'end') result.append(icon(name));
    if (label) { result.setAttribute('aria-label', label); result.title = label; }
    if (onClick) result.onclick = onClick;
    return appearance(result, { variant, glass });
  }
  function segmentedControl({ items = [], value, label = '항목 선택', onChange, disabled = false, variant, glass } = {}) {
    const root = node('div', 'ui-segmented-control'); root.setAttribute('role', 'group'); root.setAttribute('aria-label', label);
    let selected = value;
    const buttons = items.map(item => {
      const control = button({ text: item.label, icon: item.icon, variant: 'ghost', size: 'sm', disabled: disabled || item.disabled, onClick: () => choose(item.value) });
      root.append(control); return control;
    });
    function update() { buttons.forEach((control, index) => control.setAttribute('aria-pressed', String(items[index].value === selected))); }
    function choose(next) { if (selected === next) return; selected = next; update(); onChange?.(next); }
    root.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const enabled = buttons.filter(control => !control.disabled); if (!enabled.length) return;
      event.preventDefault(); const index = enabled.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length;
      const control = enabled[next]; choose(items[buttons.indexOf(control)].value); control.focus();
    });
    appearance(root,{variant,glass});
    update(); return { element: root, setValue(next) { selected = next; update(); }, get value() { return selected; } };
  }
  function input({ variant, glass, type = 'text', value = '', placeholder = '', disabled = false, readOnly = false, invalid = false, rows = 3, resizable = false, onChange, min, max, step, accept } = {}) {
    const result = node(type === 'textarea' ? 'textarea' : 'input', 'ui-input');
    if (type !== 'textarea') result.type = type;
    else { result.rows = rows; result.dataset.resizable = String(resizable); }
    if (type !== 'file') result.value = value;
    result.placeholder = placeholder; result.disabled = disabled; result.readOnly = readOnly;
    if (invalid) result.setAttribute('aria-invalid', 'true');
    for (const [key, val] of Object.entries({ min, max, step, accept })) if (val !== undefined) result.setAttribute(key, val);
    if (onChange) result.oninput = () => onChange(result.value);
    return appearance(result, { variant, glass });
  }
  function field({ variant, glass, label, control, hint, error } = {}) {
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
    return appearance(result, { variant, glass });
  }
  function choice({ variant, glass, type = 'checkbox', label, checked = false, disabled = false, indeterminate = false, name, value, onChange } = {}) {
    const result = node('label', 'ui-choice');
    const control = node('input'); control.type = type;
    control.checked = checked; control.disabled = disabled; control.indeterminate = indeterminate;
    if (name) control.name = name;
    if (value !== undefined) control.value = value;
    if (onChange) control.onchange = () => onChange(control.checked, control.value);
    const mark = node('span', 'ui-choice-mark'); mark.setAttribute('aria-hidden', 'true');
    result.append(control, mark, node('span', '', label));
    return appearance(result, { variant, glass });
  }
  function select({ variant, glass, options = [], value, placeholder = '선택하세요', disabled = false, label = '항목 선택', onChange } = {}) {
    const root = node('div', 'ui-select');
    const trigger = button({ label, disabled }); trigger.classList.add('ui-select-trigger');
    trigger.setAttribute('role', 'combobox'); trigger.setAttribute('aria-haspopup', 'listbox'); trigger.setAttribute('aria-expanded', 'false');
    const caption = node('span'); trigger.append(caption, icon('expand_more'));
    const popup = node('div', 'ui-select-popover'); popup.popover = 'auto';
    appearance(trigger, { variant, glass }); appearance(popup, { variant, glass });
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
  function modal({ variant, glass, title = '', description = '', content, footer, footerFixed = true, dim = true, dimVariant = 'dark', closeOnDim = true, closeOnEscape = true, clickOnly = false, onClose } = {}) {
    if (!['dark', 'light'].includes(dimVariant)) throw new RangeError('딤 종류는 dark 또는 light로 지정해주세요.');
    const dialog = node('dialog', 'ui-modal'); dialog.dataset.dim = String(dim);
    dialog.dataset.dimVariant = dimVariant;
    appearance(dialog, { variant, glass });
    dialog.dataset.footerFixed = String(footerFixed);
    const headingId = 'ui-modal-' + ++sequence;
    dialog.setAttribute('aria-labelledby', headingId);
    const header = node('header', 'ui-modal-header');
    const heading = node('h2', '', title); heading.id = headingId;
    let closing = false;
    async function close() {
      if (!dialog.open || closing) return;
      closing = true; down = null; dialog.dataset.closing = 'true';
      const styles = getComputedStyle(dialog);
      const exit = dialog.classList.contains('ui-sheet') ? 'translate(' + styles.getPropertyValue('--sheet-x').trim() + ', ' + styles.getPropertyValue('--sheet-y').trim() + ')' : 'translateY(8px) scale(.98)';
      await motion(dialog, [{ opacity: 1, transform: 'translate(0, 0) scale(1)' }, { opacity: 0, transform: exit }], 'fast');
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
    dialog.addEventListener('cancel', event => { event.preventDefault(); if (closeOnEscape && !clickOnly) close(); });
    if (clickOnly) {
      const blockActivation = event => {
        if (['Enter',' ','Escape'].includes(event.key)) { event.preventDefault(); event.stopImmediatePropagation(); }
      };
      dialog.addEventListener('keydown', blockActivation, true);
      dialog.addEventListener('keyup', blockActivation, true);
      dialog.addEventListener('click', event => { if (event.detail === 0) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
    }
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
  function messageDialog({ title = '알림', message = '', confirmText = '확인', cancelText = '취소', variant, glass, clickOnly = false } = {}, question = false) {
    return new Promise(resolve => {
      let accepted = false;
      const footer = node('div', 'ui-dialog-actions');
      const cancel = button({ text: cancelText, variant: 'secondary', onClick: () => dialog.close() });
      const accept = button({ text: confirmText, icon: 'check', variant: 'primary', onClick: () => { accepted = true; cancel.disabled = true; accept.disabled = true; dialog.close(); } });
      if (question) { cancel.autofocus = true; footer.append(cancel); } else accept.autofocus = true;
      footer.append(accept);
      const content = node('p', 'ui-dialog-message', message);
      const dialog = modal({ title, content, footer, variant, glass, clickOnly, closeOnDim: false, closeOnEscape: !clickOnly, onClose: () => resolve(question ? accepted : undefined) });
      dialog.element.setAttribute('role', 'alertdialog'); content.id = 'ui-dialog-message-' + ++sequence;
      dialog.element.setAttribute('aria-describedby', content.id); dialog.open();
    });
  }
  const alert = options => messageDialog(options);
  const confirm = options => messageDialog(options, true);
  const toastRegions = new Map();
  function toast({ title = '', description = '', variant = 'info', glass, tone = 'info', position = 'top-center', duration = 4500, action, dismissible = true } = {}) {
    position = ({ 'center-top': 'top-center', 'center-bottom': 'bottom-center' })[position] || position;
    if (!positions.includes(position)) position = 'top-center';
    let region = toastRegions.get(position);
    if (!region) {
      region = node('div', 'ui-toasts'); region.dataset.position = position; region.setAttribute('aria-label', '알림');
      document.body.append(region); toastRegions.set(position, region);
    }
    const status = variant === 'glass' ? tone : variant;
    const item = node('div', 'ui-toast'); item.dataset.variant = status; appearance(item, { variant, glass });
    item.setAttribute('role', status === 'error' ? 'alert' : 'status'); item.setAttribute('aria-atomic', 'true');
    const statusIcon = node('span', 'ui-toast-status'); statusIcon.setAttribute('aria-hidden', 'true');
    statusIcon.append(icon(({ success: 'check', error: 'error', warning: 'warning' })[status] || 'info')); item.append(statusIcon);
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
    if (action) {
      const actionButton = button({ text: action.label, variant: 'outline', size: 'sm', onClick: () => { action.onClick?.(); dismiss(); } });
      actionButton.classList.add('ui-toast-action'); item.append(actionButton);
    }
    if (dismissible) {
      const closeButton = button({ icon: 'close', size: 'icon', variant: 'ghost', label: '알림 닫기', onClick: dismiss });
      closeButton.classList.add('ui-toast-close'); item.append(closeButton);
    }
    const pause = () => { clearTimeout(timer); remaining = Math.max(0, remaining - (Date.now() - started)); };
    const resume = () => { clearTimeout(timer); if (!dismissing && duration > 0 && !item.matches(':hover') && !item.contains(document.activeElement)) { started = Date.now(); timer = setTimeout(dismiss, remaining); } };
    item.onmouseenter = pause; item.onmouseleave = resume; item.onfocusin = pause; item.onfocusout = () => queueMicrotask(resume);
    region.append(item); resume();
    item.addEventListener('room:dismiss', dismiss);
    const visible = [...region.children].filter(node => node.dataset.closing !== 'true');
    while (visible.length > 4) visible.shift().dispatchEvent(new Event('room:dismiss'));
    return { element: item, dismiss };
  }
  function container({ title, description, children = [], variant = 'default', glass } = {}) {
    const result = node('section', 'ui-container ui-container-' + variant);
    if (title) result.append(node('h3', '', title));
    if (description) result.append(node('p', 'ui-hint', description));
    result.append(...children); return appearance(result, { variant, glass });
  }
  function badge({ text = '', status = 'pending', variant, glass } = {}) {
    const result = node('span', 'badge', text); result.dataset.status = status;
    return appearance(result, { variant, glass });
  }
  function layout({ variant, glass, children = [], direction = 'row', columns = 2, gap = 'md' } = {}) {
    const result = node('div', 'ui-layout ui-layout-' + direction + ' ui-gap-' + gap);
    if (direction === 'grid') result.dataset.columns = String(columns);
    result.append(...children); return appearance(result, { variant, glass });
  }
  function list({ variant, glass, items = [], onSelect } = {}) {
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
    return appearance(result, { variant, glass });
  }
  function table({ variant, glass, caption = '작업 목록', columns = [], rows = [], emptyText = '표시할 데이터가 없습니다.' } = {}) {
    const wrap = node('div', 'ui-table-scroll'); const result = node('table', 'ui-table');
    result.append(node('caption', 'sr-only', caption));
    const head = node('thead'), tr = node('tr');
    columns.forEach(column => { const th = node('th', '', column.label); th.scope = 'col'; tr.append(th); }); head.append(tr);
    const body = node('tbody');
    rows.forEach(row => { const line = node('tr'); columns.forEach(column => { const cell = node('td'); const value = column.render ? column.render(row[column.key], row) : row[column.key]; cell.append(value instanceof Node ? value : document.createTextNode(String(value ?? ''))); line.append(cell); }); body.append(line); });
    if (!rows.length) { const line = node('tr'), cell = node('td', 'ui-empty', emptyText); cell.colSpan = Math.max(1, columns.length); line.append(cell); body.append(line); }
    result.append(head, body); wrap.append(result); return appearance(wrap, { variant, glass });
  }
  function tabs({ variant, glass, items = [], value, label = '탭 선택', onChange } = {}) {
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
    return appearance(root, { variant, glass });
  }
  function disclosure({ title = '', icon: name, content, open = false, disabled = false, variant, glass, onChange } = {}) {
    const root = node('details', 'ui-disclosure'); root.open = open;
    const summary = node('summary', 'ui-disclosure-trigger');
    const body = node('div', 'ui-disclosure-content'); body.id = 'ui-disclosure-' + ++sequence;
    const caption = node('span', 'ui-disclosure-caption', title); if (name) caption.prepend(icon(name));
    summary.append(icon('expand_more'), caption);
    summary.setAttribute('aria-controls', body.id);
    summary.setAttribute('aria-disabled', String(disabled)); summary.tabIndex = disabled ? -1 : 0;
    summary.onclick = event => { if (disabled) event.preventDefault(); };
    if (content) body.append(content);
    root.append(summary, body);
    root.addEventListener('toggle', () => { onChange?.(root.open); });
    appearance(root, { variant, glass });
    return { element: root, get open() { return root.open; }, setOpen(value) { if (!disabled) root.open = !!value; } };
  }
  function cliCard({ title = 'CLI', locked = true, disabled = false, empty = false, emptyMessage = '', interrupted = false, working = false, workingColor = null, workingHighlightColor = '#fff1d6', workingHighlightSize = 160, workingDuration = 4, variant, glass, onChange, onWheel } = {}) {
    const element = node('section', 'ui-cli-card'), header = node('header', 'ui-cli-card-header');
    const state = node('span', 'ui-cli-card-state'); state.setAttribute('role', 'status');
    const footer = node('div', 'ui-cli-card-footer'), inputState = button({text:'수동 작성 잠금',variant:'ghost',onClick:()=>{if(locked)unlock();else setLocked(true);}});
    inputState.classList.add('ui-cli-card-input-state'); footer.append(inputState);
    const viewport = node('div', 'ui-cli-card-viewport'), host = node('div', 'ui-cli-card-host');
    if (empty && emptyMessage) {
      const notice = node('div','ui-cli-card-empty'); notice.setAttribute('role','status');
      notice.append(icon('terminal'),node('p','',emptyMessage)); host.append(notice);
    }
    const cover = node('div', 'ui-cli-card-cover'); cover.tabIndex = 0; cover.setAttribute('role', 'button');
    let asking = false,issue='';
    const lock = button({text:'잠금',icon:'lock',size:'sm',variant:'ghost',onClick:()=>setLocked(true)});
    header.append(icon('terminal'), node('strong', '', title), state, lock);
    const body = node('div', 'ui-cli-card-body');
    viewport.append(host, cover); body.append(viewport, footer); element.append(header, body);
    function render() {
      state.textContent = disabled ? '종료됨 · 수동 작성 불가' : issue || (interrupted ? '중단 · CLI 유지' : working ? '작업 중' : '');
      state.hidden = empty || (!disabled && !interrupted && !working && !issue);
      element.dataset.working = String(working && !disabled && !interrupted && !empty && !issue);
      footer.hidden = empty || disabled;
      inputState.textContent = locked ? '수동 작성 잠금' : '수동 작성';
      inputState.title = locked ? '클릭하여 수동 작성 잠금 해제' : '클릭하여 수동 작성 잠금';
      cover.hidden = empty || !locked || disabled;
      cover.setAttribute('aria-label', '수동 작성 잠금 해제');
      cover.title = '클릭하여 수동 작성 잠금 해제';
      lock.hidden = empty || locked || disabled;
      host.inert = locked && !disabled;
      element.dataset.locked = String(locked);
    }
    function setLocked(value) { locked = !!value; render(); onChange?.(!locked && !disabled); }
    function setWorkingColor(value) {
      if (value == null) { element.style.removeProperty('--cli-working-color'); return; }
      if (typeof value !== 'string' || !CSS.supports('color',value)) throw new RangeError('작업 중 테두리에 사용할 색상을 지정해주세요.');
      element.style.setProperty('--cli-working-color',value);
    }
    function setWorkingHighlightColor(value) {
      if (typeof value !== 'string' || !CSS.supports('color',value)) throw new RangeError('이동 하이라이트에 사용할 색상을 지정해주세요.');
      element.style.setProperty('--cli-working-highlight-color',value);
    }
    function setWorkingAnimation({highlightSize = workingHighlightSize, duration = workingDuration} = {}) {
      if (!Number.isFinite(highlightSize) || highlightSize < 30 || highlightSize > 300 || !Number.isFinite(duration) || duration < 1 || duration > 30) throw new RangeError('하이라이트 범위는 30~300도, 주기는 1~30초입니다.');
      workingHighlightSize = highlightSize; workingDuration = duration;
      element.style.setProperty('--cli-highlight-size',highlightSize+'deg');
      element.style.setProperty('--cli-highlight-duration',duration+'s');
    }
    async function unlock() {
      if (asking || disabled || !locked) return;
      asking = true;
      try {
        const styles = variant === 'glass' ? getComputedStyle(element) : null;
        const presentation = styles ? {variant,glass:{color:styles.getPropertyValue('--glass-color').trim(),opacity:Number(styles.getPropertyValue('--glass-opacity')),blur:parseFloat(styles.getPropertyValue('--glass-blur'))}} : {};
        const accepted = await confirm({...presentation,title:'CLI에 직접 작성할까요?',message:'직접 입력한 내용은 CLI에 바로 전달됩니다. 실행 중인 작업에 영향을 줄 수 있습니다.',confirmText:'네',cancelText:'아니요',clickOnly:true});
        if (accepted && !disabled && element.isConnected) setLocked(false);
      } finally { asking = false; }
    }
    cover.onclick = event => { event.preventDefault(); event.stopPropagation(); unlock(); };
    footer.onclick = event => {
      if (event.target.closest('button') || empty || disabled) return;
      event.preventDefault(); event.stopPropagation();
      if (locked) unlock(); else setLocked(true);
    };
    cover.addEventListener('wheel', event => {
      if (!locked || disabled || !onWheel || event.ctrlKey) return;
      event.preventDefault(); event.stopPropagation(); onWheel(event);
    }, {passive:false});
    cover.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); unlock(); } };
    appearance(element,{variant,glass});
    setWorkingColor(workingColor); setWorkingHighlightColor(workingHighlightColor); setWorkingAnimation(); render();
    return {element,host,get writable(){return !locked && !disabled;},setLocked,setWorkingColor,setWorkingHighlightColor,setWorkingAnimation,setIssue(value){issue=value||'';render();},setWorking(value){working=!!value;render();},setInterrupted(value){interrupted=!!value;render();},setDisabled(value){const previous=!locked&&!disabled;disabled=!!value;if(disabled)locked=true;render();if(previous!==(!locked&&!disabled))onChange?.(!locked&&!disabled);}};
  }
  function cli({ variant, glass, title = 'Agent terminal', lines = [], status = '읽기 전용 미리보기' } = {}) {
    const root = node('section', 'ui-cli'); const header = node('header');
    header.append(icon('terminal'), node('strong', '', title), node('span', 'ui-hint', status));
    const output = node('pre', 'ui-cli-output'); output.tabIndex = 0; output.setAttribute('aria-label', title + ' 출력');
    output.textContent = lines.join('\n'); root.append(header, output); appearance(root, { variant, glass });
    return { element: root, append(text) { output.append(document.createTextNode(text)); output.scrollTop = output.scrollHeight; }, clear() { output.textContent = ''; } };
  }
  return { node, loading, appearance, icon, icons, positions, motion, button, segmentedControl, input, field, choice, select, modal, alert, confirm, toast, container, badge, layout, list, table, tabs, disclosure, cli, cliCard };
})();
