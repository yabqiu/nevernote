import { toast } from './feedback.js';
// Keep resize controls outside contenteditable so notes store only size and wrapping.
export function imageResize(edit, save, openMedia, dialog, exportSVG) {
  const frame = document.getElementById('imageFrame');
  const grip = document.getElementById('imageGrip');
  const label = document.getElementById('imageDimensions');
  const layout = document.getElementById('imageLayout');
  const effects = {imageBorder:'data-border', imageRounded:'data-rounded', imageShadow:'data-shadow'};
  const download = document.getElementById('diagramExport');
  download.onclick = async () => {
    if (!image || !item.matches('[data-flow]')) return;
    try { await exportSVG(item); }
    catch { toast('Could not export the diagram. Check the Mermaid source.', true); }
  };
  layout.onmousedown = (e) => e.preventDefault();
  layout.onclick = (e) => {
    const button = e.target.closest('button');
    const effect = effects[button?.id];
    if (image && effect) {
      image.toggleAttribute(effect);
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
  const open = document.getElementById('mediaOpen');
  const large = document.getElementById('diagramLarge');
  const caption = document.getElementById('imageCaption');
  large.onclick = () => {
    const target = image;
    hide();
    if (target && edit.contains(target)) openMedia(target);
  };
  caption.onclick = () => {
    const photo = image;
    const wrapper = photo.closest('[data-photo]');
    const existing = wrapper?.querySelector('[data-caption]');
    hide();
    dialog('Image caption', '<input id="captionText" aria-label="Caption" placeholder="Add a caption…" autofocus>', () => {
      if (!edit.contains(photo)) return;
      const value = input.value.trim();
      if (!value && wrapper) {
        if (wrapper.dataset.wrap) photo.dataset.wrap = wrapper.dataset.wrap;
        wrapper.replaceWith(photo);
      } else if (value) {
        const container = wrapper || document.createElement('span');
        if (!wrapper) {
          container.dataset.photo = '';
          container.contentEditable = 'false';
          if (photo.dataset.wrap) container.dataset.wrap = photo.dataset.wrap;
          delete photo.dataset.wrap;
          photo.replaceWith(container);
          container.append(photo);
        }
        const label = existing || document.createElement('span');
        label.dataset.caption = '';
        label.textContent = value;
        if (!existing) container.append(label);
      }
      save();
      if (value || wrapper) toast(value ? 'Caption saved' : 'Caption removed');
    }, 'Save');
    const input = document.getElementById('captionText');
    input.value = existing?.textContent || '';
    input.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        document.getElementById('ok').click();
      }
    };
  };
  open.onclick = () => {
    const target = item?.matches('[data-flow]') ? item : image;
    hide();
    if (target && edit.contains(target)) openMedia(target);
  };
  document.getElementById('mediaReset').onclick = () => grip.ondblclick();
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
        : image.dataset.drawing && bottom + layout.offsetHeight + 6 <= view.bottom
          ? bottom + 6
          : Math.min(top + 6, view.bottom - layout.offsetHeight)) + 'px';
    const rightDiagram = item.matches('[data-flow]') && item.dataset.wrap === 'right';
    frame.classList.toggle('rightDiagram',rightDiagram);
    opposite.style.left = rightDiagram ? '100%' : '0%';
    opposite.style.cursor = rightDiagram ? 'nwse-resize' : 'nesw-resize';
    opposite.dataset.direction = rightDiagram ? 'se' : 'sw';
    grip.dataset.direction = rightDiagram ? 'sw' : 'se';
    for (const [id, attr] of Object.entries(effects))
      document.getElementById(id).setAttribute('aria-pressed', String(image.hasAttribute(attr)));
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
    if (image?.dataset.drawing && e.target.closest('#drawing,#moreTools,#winInsert')) return;
    hide();
    if (e.button !== 0 || e.target.tagName !== 'IMG' || !edit.contains(e.target)) return;
    image = e.target;
    item = image.closest('[data-flow],[data-photo]') || image;
    const diagram = item.matches('[data-flow]');
    download.hidden = large.hidden = !diagram;
    caption.hidden = diagram;
    layout.style.maxWidth = edit.clientWidth + 'px';
    open.title = diagram ? 'Edit Mermaid diagram' : 'Preview image';
    open.setAttribute('aria-label',open.title);
    open.querySelector('circle').style.display = diagram ? 'none' : '';
    open.querySelector('path').setAttribute('d',diagram ? 'M4 18l1-5L17 1l4 4L9 17zM14 4l4 4' : 'm14 13 6 6M7 8h6m-3-3v6');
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
  function addPoint(direction, x, y, cursor) {
    const point = document.createElement('span');
    point.className = 'resizePoint';
    point.dataset.direction = direction;
    point.style.cssText = 'left:'+x+'%;top:'+y+'%;cursor:'+cursor+'-resize';
    point.title = grip.title;
    point.ondblclick = () => grip.ondblclick();
    frame.append(point);
    return point;
  }
  const opposite = addPoint('sw',0,100,'nesw');
  addPoint('nw',0,0,'nwse');
  addPoint('n',50,0,'ns');
  addPoint('ne',100,0,'nesw');
  addPoint('e',100,50,'ew');
  addPoint('w',0,50,'ew');
  addPoint('s',50,100,'ns');
  frame.onpointerdown = e => {
    if (e.button !== 0 || !image || !e.target.matches('.resizePoint')) return;
    e.preventDefault();
    e.target.setPointerCapture(e.pointerId);
    const {width,height} = image.getBoundingClientRect();
    const centered = item.matches('[data-flow]') && !item.dataset.wrap;
    const dir = e.target.dataset.direction;
    drag = {x:e.clientX,y:e.clientY,width,ratio:width/height,
      horizontal: (dir.includes('w') ? -1 : dir.includes('e') ? 1 : 0) * (centered ? 2 : 1),
      vertical: dir.includes('n') ? -1 : dir.includes('s') ? 1 : 0};
  };
  frame.onpointermove = e => {
    if (!drag) return;
    const dx = (e.clientX-drag.x)*drag.horizontal;
    const dy = (e.clientY-drag.y)*drag.vertical;
    resize(drag.width + (Math.abs(dx) >= Math.abs(dy) ? dx : dy*drag.ratio));
  };
  frame.onlostpointercapture = () => {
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
    if (e.target.closest('#drawing,#moreTools') && ['Enter',' '].includes(e.key)) return;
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
  return { clearImage:hide, selectedDrawing:() => !frame.hidden && image?.dataset.drawing && edit.contains(image) ? image : null };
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
