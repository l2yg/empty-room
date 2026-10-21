(() => {
  const U = window.RoomUI;
  let sequence = 0;
  function dropdown({ text = '메뉴', label = text, icon = 'expand_more', items = [], align = 'start', side = 'bottom', disabled = false, variant, glass, onSelect } = {}) {
    if (!['start', 'end'].includes(align) || !['top', 'bottom'].includes(side)) throw new RangeError('메뉴 위치를 확인해주세요.');
    const root = U.node('div', 'ui-dropdown');
    const trigger = U.button({ text, icon, label, disabled, variant: variant === 'glass' ? 'glass' : 'outline', glass });
    const popup = U.node('div', 'ui-dropdown-menu');
    popup.popover = 'auto'; popup.id = 'ui-menu-' + ++sequence;
    popup.setAttribute('role', 'menu'); popup.setAttribute('aria-label', label);
    trigger.setAttribute('aria-haspopup', 'menu'); trigger.setAttribute('aria-expanded', 'false'); trigger.setAttribute('aria-controls', popup.id);
    U.appearance(popup, { variant, glass });
    const controls = [];
    let buffer = '', typedAt = 0;
    const available = () => controls.filter(control => !control.disabled);
    function close() { if (popup.matches(':popover-open')) popup.hidePopover(); }
    function place() {
      const rect = trigger.getBoundingClientRect();
      popup.style.maxWidth = Math.max(0, window.innerWidth - 24) + 'px';
      popup.style.maxHeight = Math.max(0, window.innerHeight - 24) + 'px';
      const height = popup.getBoundingClientRect().height;
      const below = window.innerHeight - rect.bottom - 12, above = rect.top - 12;
      const useTop = side === 'top' ? above >= height || above > below : below < height && above > below;
      popup.style.maxHeight = Math.max(0, useTop ? above - 6 : below - 6) + 'px';
      const width = popup.getBoundingClientRect().width;
      popup.style.left = Math.max(12, Math.min(align === 'end' ? rect.right - width : rect.left, window.innerWidth - width - 12)) + 'px';
      popup.style.top = useTop ? 'auto' : rect.bottom + 6 + 'px';
      popup.style.bottom = useTop ? window.innerHeight - rect.top + 6 + 'px' : 'auto';
    }
    function open(last = false) {
      if (disabled || !root.isConnected || !available().length) return;
      if (!popup.matches(':popover-open')) popup.showPopover();
      place(); (last ? available().at(-1) : available()[0]).focus({ preventScroll: true });
    }
    items.forEach(item => {
      if (item.type === 'separator') { const divider = U.node('div', 'ui-dropdown-separator'); divider.setAttribute('role', 'separator'); popup.append(divider); return; }
      const control = U.button({ text: item.label, icon: item.icon, variant: 'ghost', disabled: item.disabled, onClick: () => {
        if (item.closeOnSelect !== false) { close(); trigger.focus({ preventScroll: true }); }
        item.onSelect?.(item); onSelect?.(item);
      } });
      control.classList.add('ui-dropdown-item'); control.tabIndex = -1; control.setAttribute('role', 'menuitem');
      if (item.destructive) control.classList.add('ui-dropdown-danger');
      if (item.shortcut) control.append(U.node('span', 'ui-dropdown-shortcut', item.shortcut));
      controls.push(control); popup.append(control);
    });
    trigger.onclick = () => popup.matches(':popover-open') ? close() : open();
    trigger.onkeydown = event => {
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); open(event.key === 'ArrowUp'); }
    };
    popup.onkeydown = event => {
      const enabled = available();
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const index = enabled.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length;
        enabled[next]?.focus({ preventScroll: true });
      } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); trigger.focus({ preventScroll: true }); }
      else if (event.key === 'Tab') { close(); trigger.focus({ preventScroll: true }); }
      else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault(); buffer = Date.now() - typedAt > 700 ? event.key : buffer + event.key; typedAt = Date.now();
        enabled.find(control => control.textContent.toLocaleLowerCase().startsWith(buffer.toLocaleLowerCase()))?.focus({ preventScroll: true });
      }
    };
    const reposition = () => { if (popup.matches(':popover-open')) place(); };
    const observer = new ResizeObserver(reposition);
    popup.addEventListener('toggle', () => {
      const opened = popup.matches(':popover-open'); trigger.setAttribute('aria-expanded', String(opened));
      if (opened) { window.addEventListener('resize', reposition); window.addEventListener('scroll', reposition, true); observer.observe(trigger); }
      else { window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true); observer.disconnect(); }
    });
    root.append(trigger, popup);
    return { element: root, trigger, open, close, destroy() { close(); observer.disconnect(); window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true); root.remove(); } };
  }
  function sheet({ side = 'bottom', size = 'md', excludeSidebar = true, ...options } = {}) {
    if (!['bottom', 'top', 'left', 'right'].includes(side)) throw new RangeError('시트 방향을 확인해주세요.');
    if (!['sm', 'md', 'lg'].includes(size)) throw new RangeError('시트 크기를 확인해주세요.');
    const result = U.modal(options);
    result.element.classList.add('ui-sheet'); result.element.dataset.side = side; result.element.dataset.size = size;
    const sidebar = document.querySelector('.sidebar');
    function position() {
      const width = excludeSidebar && sidebar && getComputedStyle(sidebar).display !== 'none' ? Math.max(0, Math.min(sidebar.getBoundingClientRect().right, window.innerWidth)) : 0;
      result.element.style.setProperty('--sheet-sidebar-width', width + 'px');
    }
    const observer = new ResizeObserver(position);
    result.element.addEventListener('close', () => { observer.disconnect(); window.removeEventListener('resize', position); });
    return { ...result, open() {
      position(); result.open();
      if (sidebar) observer.observe(sidebar);
      window.addEventListener('resize', position);
    } };
  }
  function sidePanel({ title = '', content, onClose } = {}) {
    const element = U.node('aside', 'ui-side-panel'); element.hidden = true;
    element.setAttribute('role', 'region'); element.setAttribute('aria-label', title);
    const header = U.node('header', 'ui-side-panel-header');
    const heading = U.node('h2', '', title);
    const closeButton = U.button({ icon: 'close', size: 'icon', variant: 'ghost', label: '패널 닫기', onClick: close });
    header.append(heading, closeButton);
    const body = U.node('div', 'ui-side-panel-body'); if (content) body.append(content);
    element.append(header, body);
    element.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } });
    let opener, animation, revision = 0, opened = false;
    async function animate(frames, duration) {
      animation?.cancel();
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const current = element.animate(frames, { duration, easing: 'ease-out' }); animation = current;
      try { await current.finished; } catch {}
      if (animation === current) animation = null;
    }
    async function close() {
      if (!opened) return;
      opened = false; const token = ++revision;
      await animate([{ opacity: 1, transform: 'translate3d(0,0,0)' }, { opacity: 0, transform: 'translate3d(12px,0,0)' }], 110);
      if (token !== revision) return;
      element.hidden = true; onClose?.(); if (opener?.isConnected) opener.focus({ preventScroll: true });
    }
    return { element, body, open({ focus = true } = {}) {
      if (!opened) {
        opened = true; ++revision; opener = document.activeElement; element.hidden = false;
        animate([{ opacity: 0, transform: 'translate3d(16px,0,0)' }, { opacity: 1, transform: 'translate3d(0,0,0)' }], 160);
      }
      if (focus) closeButton.focus({ preventScroll: true });
    }, close };
  }
  Object.assign(U, { dropdown, sheet, sidePanel, bottomSheet: options => sheet({ ...options, side: 'bottom' }) });
})();
