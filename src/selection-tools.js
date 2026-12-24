const $ = id => document.getElementById(id);

export function setupSelectionTools({edit, bar, showPalette}) {
  const floating = $('selectionTools');
  const controls = [...bar.querySelectorAll('[data-c]'), $('textInk'), $('backInk'), $('webLink')];
  const pairs = controls.map(source => {
    const button = source.cloneNode(true);
    button.removeAttribute('id');
    button.removeAttribute('data-c');
    button.dataset.tool = source.id || source.dataset.c;
    button.onclick = () => {
      if (source.classList.contains('ink')) showPalette(source,button);
      else source.click();
      schedule();
    };
    floating.append(button);
    return {source,button};
  });
  floating.onmousedown = event => event.preventDefault();

  let frame, selecting = false, dismissed = false;

  function update() {
    frame = 0;
    const selection = getSelection();
    const selectionOnly = $('toolbarMode').value === 'selection';
    const valid = (!bar.hidden || selectionOnly) && selection.rangeCount && edit.contains(selection.anchorNode) &&
      edit.contains(selection.focusNode) && $('imageFrame').hidden;
    const range = valid && selection.getRangeAt(0);
    const base = range && range.commonAncestorContainer;
    const node = base && (base.nodeType === Node.TEXT_NODE ? base.parentElement : base);
    const code = node && node.closest('pre');
    if (!range || code || range.collapsed || selecting || dismissed || !(selectionOnly || $('floatingToolbar').checked) ||
        !(edit.contains(document.activeElement) || floating.contains(document.activeElement)) ||
        !selection.toString().trim() ||
        document.querySelector('dialog[open], #blocks:not([hidden]), #tableTools:not([hidden]), #tablePicker:not([hidden]), #moreTools[aria-expanded=true]') ||
        (!$('stylePanel').hidden && !floating.querySelector('[aria-expanded=true]'))) {
      floating.hidden = true;
      return;
    }
    const bounds = range.getBoundingClientRect();
    const view = edit.getBoundingClientRect();
    const left = Math.max(bounds.left, view.left), right = Math.min(bounds.right, view.right);
    if (right <= left || bounds.bottom <= view.top || bounds.top >= view.bottom) {
      floating.hidden = true;
      return;
    }
    for (const {button, source} of pairs) {
      if (source.hasAttribute('aria-pressed')) button.setAttribute('aria-pressed',source.getAttribute('aria-pressed'));
      if (source.classList.contains('ink')) button.style.setProperty('--ink',source.style.getPropertyValue('--ink'));
    }
    floating.hidden = false;
    const width = floating.offsetWidth, height = floating.offsetHeight;
    const x = Math.max(8, Math.min((left + right - width)/2, innerWidth - width - 8));
    const above = bounds.top - height - 7;
    const below = bounds.bottom + 7;
    const y = above >= view.top ? above : below + height <= view.bottom ? below : view.top - height - 5;
    floating.style.left = x + 'px';
    floating.style.top = Math.max(6,Math.min(y,innerHeight-height-6)) + 'px';
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  document.addEventListener('selectionchange', () => { dismissed = false; schedule(); });
  $('floatingToolbar').addEventListener('change',schedule);
  document.addEventListener('focusin',schedule);
  document.addEventListener('focusout',schedule);
  document.addEventListener('pointerdown',event => {
    if (edit.contains(event.target)) {
      selecting = true;
      floating.hidden = true;
    }
  });
  for (const event of ['pointerup','pointercancel']) {
    document.addEventListener(event, () => { selecting = false; schedule(); },true);
  }
  document.addEventListener('keydown',event => {
    if (event.key === 'Escape' && !floating.hidden) {
      if (floating.contains(document.activeElement)) edit.focus({preventScroll:true});
      dismissed = true;
      floating.hidden = true;
    }
  });
  window.addEventListener('resize',schedule);
  window.addEventListener('blur',() => { selecting = false; floating.hidden = true; });
  window.addEventListener('focus',schedule);
  edit.addEventListener('scroll',schedule);
  edit.addEventListener('input',schedule);
  new ResizeObserver(schedule).observe(edit);
  const observer = new MutationObserver(schedule);
  for (const el of [bar,$('imageFrame'),$('stylePanel'),$('moreTools'),$('tablePicker'),$('tableTools'),$('blocks'),...controls]) {
    observer.observe(el,{attributes:true,attributeFilter:['hidden','aria-expanded','aria-pressed','style']});
  }
}
