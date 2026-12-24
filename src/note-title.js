// Match the textarea's wrapping without forcing layout on each keystroke.
export function setupNoteTitle(title, measure, edit) {
  function update() {
    measure.textContent = title.value;
  }
  title.addEventListener('input', update);
  title.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text/plain');
    if (!text || !/[\r\n]/.test(text)) return;
    event.preventDefault();
    document.execCommand('insertText', false, text.replace(/[\r\n]+/g, ' '));
  });

  function onLastLine() {
    if (title.selectionStart !== title.selectionEnd) return false;
    if (title.selectionEnd === title.value.length) return true;
    const caret = document.createRange();
    caret.setStart(measure.firstChild, title.selectionEnd);
    caret.collapse(true);
    return caret.getBoundingClientRect().top >= measure.getBoundingClientRect().bottom -
      parseFloat(getComputedStyle(measure).lineHeight);
  }

  title.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented) return;
    const key = event.key;
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && key.toLowerCase() === 'a') {
      event.preventDefault();
      title.select();
      return;
    }
    if (key === 'Escape') {
      event.preventDefault();
      title.blur();
      return;
    }
    if (key !== 'Enter') {
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      if (key !== 'Tab' && !(key === 'ArrowDown' && onLastLine())) return;
    }
    event.preventDefault();
    edit.focus({preventScroll:true});
    // Place the caret inside the first paragraph or list item, not before its block.
    let start = edit;
    while (start.firstChild) {
      const child = start.firstChild;
      if (child.nodeType !== Node.TEXT_NODE &&
          !child.matches?.('p,div:not([contenteditable=false],[data-flow]),h1,h2,h3,ul,ol,li,blockquote')) break;
      start = child;
    }
    getSelection().collapse(start, 0);
    edit.scrollTop = 0;
  });

  edit.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' || event.target !== edit || event.defaultPrevented ||
        event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    const selection = getSelection();
    if (!selection.isCollapsed || !selection.rangeCount || !edit.contains(selection.anchorNode)) return;
    const caret = selection.getRangeAt(0);
    const before = caret.cloneRange();
    before.setStart(edit, 0);
    const first = before.getClientRects()[0];
    const current = caret.getClientRects()[0];
    if (first && (!current || current.top >= first.bottom - 1)) return;
    event.preventDefault();
    title.focus();
    title.setSelectionRange(title.value.length, title.value.length);
    title.scrollTop = title.scrollHeight;
  });

  return value => {
    title.value = (value || '').replace(/[\r\n]+/g, ' ');
    title.scrollTop = 0;
    update();
  };
}
