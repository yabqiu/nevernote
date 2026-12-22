const box = '<input type="checkbox" contenteditable="false" aria-label="Mark complete">';
function task() {
  const row = document.createElement('div');
  row.className = 'task';
  // WebKit collapses a trailing normal space back to the checkbox boundary.
  row.innerHTML = box + '&nbsp;';
  return row;
}

export function checklist(edit, selection, save) {
  function focus(row, offset) {
    edit.focus();
    const previous = row.childNodes[offset - 1];
    if (previous?.nodeType === Node.TEXT_NODE) {
      getSelection().collapse(previous, previous.length);
    } else {
      getSelection().collapse(row, offset);
    }
    row.scrollIntoView({block:'nearest'});
    save();
  }
  function insert() {
    const range = selection();
    if (!range || !edit.contains(range.startContainer)) return;
    const start = range.startContainer;
    const parent = start.nodeType === 1 ? start : start.parentElement;
    if (parent.closest('pre,code,[contenteditable=false]')) return;
    const row = task();
    const block = parent.closest('p,div,h1,h2,h3');
    const existing = parent.closest('.task');
    if (existing) {
      existing.after(row);
    } else if (range.collapsed && block && block !== edit && edit.contains(block) &&
        !block.matches('[data-flow],.task,.panel') && !block.querySelector('table,pre,div')) {
      if (block.textContent || block.querySelector('img')) row.append(...block.childNodes);
      block.replaceWith(row);
    } else {
      if (!range.collapsed) row.append(document.createTextNode(range.toString()));
      range.deleteContents();
      range.insertNode(row);
    }
    focus(row, row.childNodes.length);
  }
  edit.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey ||
        !['Enter','Backspace'].includes(e.key)) return;
    const s = getSelection();
    if (!s.rangeCount || !s.isCollapsed) return;
    const node = s.anchorNode;
    const row = (node.nodeType === 1 ? node : node.parentElement).closest('.task');
    if (!row || !edit.contains(row) || !row.querySelector('input[type=checkbox]')) return;
    const empty = !row.textContent.trim() && !row.querySelector('img,table');
    if (!empty && e.key === 'Backspace') return;
    e.preventDefault();
    if (empty) {
      const p = document.createElement('p');
      p.append(document.createElement('br'));
      row.replaceWith(p);
      focus(p,0);
    } else {
      const next = task();
      const tail = s.getRangeAt(0).cloneRange();
      tail.setEnd(row,row.childNodes.length);
      const fragment = tail.extractContents();
      fragment.querySelectorAll('input').forEach(el => el.remove());
      if (!row.querySelector('input')) row.insertAdjacentHTML('afterbegin',box);
      next.append(fragment);
      row.after(next);
      focus(next,2);
    }
  });
  return insert;
}
