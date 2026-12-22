// Keep resize controls outside contenteditable so notes store only size and wrapping.
export function imageResize(edit, save) {
  const frame = document.getElementById('imageFrame');
  const grip = document.getElementById('imageGrip');
  const label = document.getElementById('imageDimensions');
  const layout = document.getElementById('imageLayout');
  const border = document.getElementById('imageBorder');
  layout.onmousedown = (e) => e.preventDefault();
  layout.onclick = (e) => {
    const button = e.target.closest('button');
    if (image && button === border) {
      image.toggleAttribute('data-border');
      position();
      save();
      return;
    }
    const mode = button?.dataset.wrap;
    if (!mode || !image) return;
    image.style.removeProperty('float');
    image.removeAttribute('align');
    if (mode === 'inline') delete item.dataset.wrap;
    else item.dataset.wrap = mode;
    position();
    save();
  };
  let image, item, drag;
  const observer = new ResizeObserver(position);
  function hide() {
    observer.disconnect();
    frame.hidden = true;
    image = item = drag = null;
  }
  function position() {
    if (!image || !edit.contains(image)) return hide();
    const box = image.getBoundingClientRect();
    const view = edit.getBoundingClientRect();
    const left = Math.max(box.left, view.left);
    const top = Math.max(box.top, view.top);
    const right = Math.min(box.right, view.right);
    const bottom = Math.min(box.bottom, view.bottom);
    frame.hidden = right <= left || bottom <= top;
    Object.assign(frame.style, {
      left: left + 'px',
      top: top + 'px',
      width: right - left + 'px',
      height: bottom - top + 'px',
    });
    layout.style.left =
      Math.max(
        view.left,
        Math.min((left + right - layout.offsetWidth) / 2, view.right - layout.offsetWidth),
      ) + 'px';
    layout.style.top =
      (top - layout.offsetHeight - 6 >= view.top
        ? top - layout.offsetHeight - 6
        : Math.min(top + 6, view.bottom - layout.offsetHeight)) + 'px';
    frame.classList.toggle('rightDiagram', item !== image && item.dataset.wrap === 'right');
    border.setAttribute('aria-pressed', String(image.hasAttribute('data-border')));
    for (const button of layout.querySelectorAll('[data-wrap]'))
      button.setAttribute(
        'aria-pressed',
        String(button.dataset.wrap === (item.dataset.wrap || 'inline')),
      );
    label.textContent = Math.round(box.width) + ' × ' + Math.round(box.height);
  }
  function resize(width) {
    const max = edit.clientWidth - 4;
    image.style.width = Math.min(max, Math.max(16, Math.round(width))) + 'px';
    image.style.height = 'auto';
    position();
  }
  document.addEventListener('pointerdown', (e) => {
    if (frame.contains(e.target)) return;
    hide();
    if (e.button !== 0 || e.target.tagName !== 'IMG' || !edit.contains(e.target)) return;
    image = e.target;
    item = image.closest('[data-flow]') || image;
    observer.observe(image);
    observer.observe(edit);
    position();
  });
  edit.addEventListener('dragstart', (e) => {
    if (e.target === image) e.preventDefault();
  });
  edit.addEventListener('scroll', position);
  window.addEventListener('resize', position);
  edit.addEventListener('input', hide);
  grip.onpointerdown = (e) => {
    if (e.button !== 0 || !image) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    // A centered diagram grows on both sides. Right floats use a left handle.
    const scale =
      item === image || item.dataset.wrap === 'left' ? 1 : item.dataset.wrap === 'right' ? -1 : 2;
    drag = { x: e.clientX, width: image.getBoundingClientRect().width, scale };
  };
  grip.onpointermove = (e) => {
    if (drag) resize(drag.width + (e.clientX - drag.x) * drag.scale);
  };
  grip.onlostpointercapture = () => {
    if (!drag) return;
    drag = null;
    if (image && edit.contains(image)) save();
  };
  grip.ondblclick = () => {
    if (!image) return;
    image.style.removeProperty('width');
    image.style.removeProperty('height');
    image.removeAttribute('width');
    image.removeAttribute('height');
    position();
    save();
  };
  document.addEventListener('keydown', (e) => {
    if (!image || drag) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.isComposing &&
        !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey &&
        !frame.hidden && edit.contains(item) && !document.querySelector('dialog[open]') &&
        (edit.contains(e.target) || frame.contains(e.target) || e.target === document.body)) {
      e.preventDefault();
      e.stopPropagation();
      // Select the whole diagram (including its source) for a single native undo.
      const target = item;
      hide();
      edit.focus({preventScroll:true});
      // Block-level non-editable nodes can be skipped by the native delete command.
      const display = target.style.display;
      if (target.hasAttribute('data-flow')) target.style.display = 'inline-block';
      const range = document.createRange();
      range.selectNode(target);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand('delete');
      target.style.display = display;
      if (edit.contains(target)) {
        target.remove();
        save();
      }
      return;
    }
    if (layout.contains(e.target) && e.key !== 'Escape') return;
    if (e.target === grip && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      resize(image.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? -10 : 10));
      save();
    } else if (e.key !== 'Tab') hide();
  }, true);
  return hide;
}

// WebKit can stretch the insertion caret across the entire inline image line.
// Paint only a text-height caret there, leaving the native selection untouched.
export function imageCaret(edit) {
  const caret = document.createElement('div');
  caret.id = 'textCaret';
  caret.hidden = true;
  document.body.append(caret);

  function update() {
    const s = getSelection();
    const node = s.anchorNode;
    const active = document.activeElement === edit && s.isCollapsed && edit.contains(node);
    const pos = active && locate(s);
    edit.classList.toggle('imageLine', Boolean(pos));
    const view = pos && edit.getBoundingClientRect();
    caret.hidden =
      !pos ||
      pos.bottom <= view.top ||
      pos.bottom > view.bottom ||
      pos.x < view.left ||
      pos.x > view.right;
    if (!caret.hidden) {
      caret.style.left = pos.x + 'px';
      caret.style.top = Math.max(view.top, pos.bottom - pos.height) + 'px';
      caret.style.height = Math.min(pos.height, pos.bottom - view.top) + 'px';
    }
  }

  function locate(s) {
    const node = s.anchorNode,
      offset = s.anchorOffset;
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    const height = Math.round(parseFloat(getComputedStyle(el).fontSize) * 1.2);
    const rect = s.getRangeAt(0).getBoundingClientRect();
    // WebKit can draw a full line-box caret immediately after a soft break.
    // A break may end one formatting span while the caret starts the next.
    function adjacent(back) {
      const sibling = back ? 'previousSibling' : 'nextSibling';
      const child = back ? 'lastChild' : 'firstChild';
      let cursor = node;
      let leaf = node.childNodes[offset - Number(back)];
      if (node.nodeType === Node.TEXT_NODE && offset === 0 && !back) return node;
      while (!leaf && cursor !== block) {
        leaf = cursor[sibling];
        cursor = cursor.parentNode;
      }
      while (leaf?.[child]) leaf = leaf[child];
      return leaf;
    }
    const block = el.closest('p,div,li,td,th,blockquote,h1,h2,h3') || edit;
    if ((node.nodeType === Node.ELEMENT_NODE || offset === 0) &&
        !el.closest('pre') && adjacent(true)?.nodeName === 'BR') {
      const next = adjacent(false);
      const probe = document.createRange();
      if (next?.nodeType === Node.TEXT_NODE && next.length) {
        probe.setStart(next, 0);
        probe.setEnd(next, 1);
      } else if (next?.nodeName === 'BR') probe.selectNode(next);
      else return;
      const line = probe.getBoundingClientRect();
      if (line.height) {
        const h = Math.min(height, line.height);
        return { x: line.left, bottom: line.top + (line.height + h) / 2, height: h };
      }
    }
    if (!edit.querySelector('img')) return;
    // A collapsed range between elements can have no layout rectangle at all.
    if (!rect.height) {
      const before = node.childNodes[offset - 1],
        after = node.childNodes[offset];
      const img = after?.nodeName === 'IMG' ? after : before;
      if (img?.nodeName !== 'IMG' || img.dataset.wrap) return;
      const box = img.getBoundingClientRect();
      return { x: img === after ? box.left : box.right, bottom: box.bottom, height };
    }
    for (const img of block.querySelectorAll('img:not([data-wrap])')) {
      const box = img.getBoundingClientRect();
      if (box.height > height && rect.top < box.bottom && rect.bottom > box.top) {
        return {
          x: rect.left,
          bottom: rect.height > height * 1.5 ? box.bottom : rect.bottom,
          height,
        };
      }
    }
  }
  let pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      update();
    });
  }
  document.addEventListener('selectionchange', schedule);
  for (const event of ['focus', 'input', 'scroll', 'load'])
    edit.addEventListener(event, schedule, true);
  edit.addEventListener('blur', () => {
    caret.hidden = true;
    edit.classList.remove('imageLine');
  });
  new ResizeObserver(schedule).observe(edit);
  window.addEventListener('resize', schedule);
}
