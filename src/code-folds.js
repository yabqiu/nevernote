// Keep all source nodes intact. Constant animation effects apply layout without
// writing transient styles into saved HTML, clipboard data or the undo stack.
const open = new WeakMap();
const pending = new WeakSet();
export function revealCode(node) {
  const pre = node?.parentElement?.closest('pre');
  if (!pre) return;
  if (open.has(pre)) open.get(pre)();
  else pending.add(pre);
}

// Measure the first hidden source line, including wrapped rows above it.
function cutoff(pre, limit, zoom) {
  const css = getComputedStyle(pre);
  const padding = parseFloat(css.paddingTop);
  const height = parseFloat(css.lineHeight);
  if (css.whiteSpace !== 'pre') {
    const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    let remaining = limit;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      let pos = -1;
      while ((pos = node.data.indexOf('\n', pos + 1)) !== -1) {
        if (--remaining) continue;
        r.setStart(node, pos);
        r.setEnd(node, pos + 1);
        const rect = r.getClientRects()[0];
        if (rect) {
          const y = (rect.top - pre.getBoundingClientRect().top) / zoom - parseFloat(css.paddingTop);
          return padding + (Math.round(y / height) + 1) * height;
        }
        break;
      }
    }
  }
  return padding + limit * height;
}

export function codeFolds(edit, pane, schedule) {
  const layer = document.getElementById('codeFolds');
  const entries = new Map();
  const counts = new WeakMap();
  function remove(pre, item) {
    item.effect?.cancel();
    item.button.remove();
    open.delete(pre);
    entries.delete(pre);
  }
  function toggle(pre, item, expanded) {
    item.expanded = expanded;
    item.effect?.cancel();
    item.effect = null;
    pre.scrollTop = 0;
    schedule();
  }
  function create(pre) {
    const button = document.createElement('button');
    const item = { button, expanded: false };
    entries.set(pre, item);
    layer.append(button);
    button.onmousedown = (e) => e.preventDefault();
    button.onclick = () => {
      if (item.expanded && pre.contains(getSelection().focusNode)) getSelection().removeAllRanges();
      toggle(pre, item, !item.expanded);
      if (!item.expanded && pre.getBoundingClientRect().top < edit.getBoundingClientRect().top)
        pre.scrollIntoView({ block: 'start' });
    };
    open.set(pre, () => {
      if (!item.expanded) toggle(pre, item, true);
    });
    return item;
  }
  edit.addEventListener('beforeinput', () => revealCode(getSelection().focusNode));
  edit.addEventListener('keydown', (e) => {
    if (/^(Arrow|Page|Home|End)/.test(e.key)) revealCode(getSelection().focusNode);
  });
  new MutationObserver((records) => {
    for (const { target } of records) {
      const pre = (target.nodeType === 1 ? target : target.parentElement)?.closest('pre');
      if (pre) {
        counts.delete(pre);
        const entry = entries.get(pre);
        if (entry) entry.dirty = true;
      }
    }
  }).observe(edit, {
    childList: true,
    subtree: true,
    characterData: true,
    attributeFilter: ['data-code-limit'],
  });

  function drawFolds() {
    for (const [pre, item] of entries) if (!edit.contains(pre) || pane.hidden) remove(pre, item);
    if (pane.hidden || (!entries.size && !edit.querySelector('pre'))) return;
    const zoom = parseFloat(edit.style.zoom) || 1;
    const area = edit.getBoundingClientRect();
    for (const pre of edit.querySelectorAll('pre')) {
      const limit = Number(pre.dataset.codeLimit ?? pane.dataset.codeLimit);
      let item = entries.get(pre);
      let count = counts.get(pre);
      if (count === undefined) {
        const text = pre.querySelector('br') ? pre.innerText : pre.textContent;
        count = text.replace(/\n$/, '').split('\n').length;
        counts.set(pre, count);
      }
      if (!Number.isSafeInteger(limit) || limit <= 0 || count <= limit) {
        if (item) remove(pre, item);
        pending.delete(pre);
        continue;
      }
      item ||= create(pre);
      if (item.limit !== limit) {
        item.limit = limit;
        item.expanded = false;
      }
      if (pending.delete(pre)) item.expanded = true;
      const geometry = [
        limit,
        pre.clientWidth,
        zoom,
        pane.className,
        document.documentElement.style.getPropertyValue('--code-size'),
      ].join('/');
      if (!item.expanded && (item.geometry !== geometry || item.count !== count || item.dirty)) {
        item.height = cutoff(pre, limit, zoom);
        item.geometry = geometry;
        item.dirty = false;
      }
      item.count = count;
      const height = item.expanded ? null : item.height;
      const key = [height, zoom].join('/');
      if (!item.effect || item.key !== key) {
        item.key = key;
        item.effect?.cancel();
        const style = { marginBottom: 36 / zoom + 12 + 'px' };
        if (height)
          Object.assign(style, {
            maxHeight: height + 'px',
            overflowY: 'hidden',
            paddingBottom: '0px',
            borderBottomLeftRadius: '0px',
            borderBottomRightRadius: '0px',
          });
        item.effect = pre.animate([style, style], { duration: 1, fill: 'both' });
      }
      const { button, expanded } = item;
      const n = count - limit;
      const label = expanded
        ? 'Collapse to ' + limit + (limit === 1 ? ' line' : ' lines')
        : 'Show ' + n + ' more ' + (n === 1 ? 'line' : 'lines');
      if (button.textContent !== label) {
        button.textContent = label;
        button.setAttribute('aria-expanded', String(expanded));
      }
      if (!expanded && pre.scrollTop) pre.scrollTop = 0;
      const box = pre.getBoundingClientRect();
      button.hidden = box.bottom < area.top || box.bottom + 30 > area.bottom;
      button.style.left = box.left + 'px';
      button.style.top = box.bottom + 'px';
      button.style.width = box.width + 'px';
    }
  }
  return { draw: drawFolds, control: pre => entries.get(pre)?.button };
}
