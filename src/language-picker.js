// Keep the select as the source of labels and values. Native WebView menus
// consume keystrokes before the editor can match a multi-character prefix.
export function enableLanguagePicker(select) {
  function open(first = '') {
    if (select.picker) return;
    const popup = document.createElement('div');
    popup.className = 'languagePicker';
    const list = document.createElement('div');
    list.id = 'languageMatches';
    list.tabIndex = -1;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Code language');
    popup.append(list);
    const host = select.closest('dialog') || select.parentElement;
    const dialog = select.closest('dialog');
    const events = new AbortController();
    const { signal } = events;
    function notifyPicker(open) {
      if (window.nativeEditorMenu && !window.nevernoteWindows)
        window.ipc.postMessage(JSON.stringify({ op: 'languagePicker', open }));
    }
    function close() {
      if (signal.aborted) return;
      notifyPicker(false);
      list.onblur = null;
      events.abort();
      popup.remove();
      delete select.picker;
    }
    select.picker = { close };
    host.append(popup);
    const box = select.getBoundingClientRect();
    const above = innerHeight - box.bottom < 270 && box.top > innerHeight - box.bottom;
    popup.style.left = Math.max(6, Math.min(box.left, innerWidth - popup.offsetWidth - 6)) + 'px';
    popup.style[above ? 'bottom' : 'top'] = (above ? innerHeight - box.top : box.bottom) + 4 + 'px';
    popup.style.maxHeight = (above ? box.top : innerHeight - box.bottom) - 12 + 'px';
    const options = Array.from(select.options);
    let active = select.selectedIndex;
    let prefix = '',
      lastKey = 0;
    function choose(option) {
      if (!option) return;
      close();
      select.focus({ preventScroll: true });
      if (select.value === option.value) return;
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function highlight(index) {
      list.children[active]?.setAttribute('aria-selected', 'false');
      active = (index + options.length) % options.length;
      const row = list.children[active];
      row.setAttribute('aria-selected', 'true');
      list.setAttribute('aria-activedescendant', row.id);
      row.scrollIntoView({ block: 'nearest' });
    }
    options.forEach((option, i) => {
      const row = document.createElement('div');
      row.id = 'languageMatch' + i;
      row.setAttribute('role', 'option');
      row.textContent = option.label;
      row.onmousedown = (e) => e.preventDefault();
      row.onclick = () => choose(option);
      list.append(row);
    });
    function locate(key) {
      const now = performance.now();
      if (now - lastKey > 1000) prefix = '';
      lastKey = now;
      prefix = key === 'Backspace' ? prefix.slice(0, -1) : prefix + key.toLowerCase();
      if (!prefix) return highlight(select.selectedIndex);
      const starts = (option) => option.label.toLowerCase().startsWith(prefix);
      let index = options.findIndex(starts);
      if (index < 0 && key !== 'Backspace') {
        prefix = key.toLowerCase();
        index = options.findIndex(starts);
      }
      if (index < 0) return;
      const option = options[index];
      if (option.label.toLowerCase() === prefix && !options.some((o) => o !== option && starts(o)))
        return choose(option);
      highlight(index);
    }
    function handleKey(e) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // The first keystroke may arrive before the native input source changes.
      if (e.isComposing || e.keyCode === 229 || e.key === 'Process') {
        e.preventDefault();
        e.stopPropagation();
        if (/^Key[A-Z]$/.test(e.code)) locate(e.code.slice(3));
        else if (e.code === 'Escape') close();
        return;
      }
      if (
        e.key.length !== 1 &&
        !['Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'Backspace'].includes(e.key)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Enter' || e.key === ' ') choose(options[active]);
      else if (e.key === 'Escape') {
        close();
        select.focus({ preventScroll: true });
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        prefix = '';
        highlight(active + (e.key === 'ArrowDown' ? 1 : -1));
      } else locate(e.key);
    }
    document.addEventListener('keydown', handleKey, { capture: true, signal });
    document.addEventListener('beforeinput', (e) => e.preventDefault(), { capture: true, signal });
    window.addEventListener('blur', close, { signal });
    window.addEventListener('pagehide', close, { signal });
    list.onblur = close;
    dialog?.addEventListener('close', close, { signal });
    window.addEventListener('resize', close, { signal });
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!popup.contains(e.target)) close();
      },
      { capture: true, signal },
    );
    list.focus({ preventScroll: true });
    notifyPicker(true);
    if (first) locate(first);
    else highlight(active);
  }
  select.onmousedown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    open();
  };
  select.onkeydown = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (e.key.length !== 1 && !['Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    open(e.key.length === 1 ? e.key.trim() : '');
  };
}
