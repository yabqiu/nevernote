// WebKit's backward delete moves only the first visual line of a paragraph.
// Replace both blocks in one undoable edit so the remaining BRs stay inline.
export function mergeSoftLines(edit, event) {
  if (
    event.key !== 'Backspace' ||
    event.defaultPrevented ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  )
    return;
  const s = getSelection();
  if (!s.rangeCount || !s.isCollapsed) return;
  const caret = s.getRangeAt(0);
  const node = caret.startContainer;
  const block = (node.nodeType === 1 ? node : node.parentElement).closest('p,div');
  if (
    !block ||
    block.parentNode !== edit ||
    !block.matches('p,div:not(.task,[data-flow],.panel)') ||
    !block.querySelector('br') ||
    !block.textContent
  )
    return;
  const prefix = document.createRange();
  prefix.selectNodeContents(block);
  prefix.setEnd(node, caret.startOffset);
  if (prefix.toString() || prefix.cloneContents().querySelector('br,img,input')) return;
  const prev = block.previousSibling;
  const bare = prev?.nodeType === Node.TEXT_NODE;
  if (
    !prev ||
    !prev.textContent.trim() ||
    (!bare && !prev.matches?.('p,div:not(.task,[data-flow],.panel)'))
  )
    return;
  const merged = bare ? document.createElement('div') : prev.cloneNode(true);
  if (bare) merged.append(prev.cloneNode());
  const offset = merged.textContent.length;
  merged.append(...block.cloneNode(true).childNodes);
  const range = document.createRange();
  range.setStartBefore(prev);
  range.setEndAfter(block);
  const index = Array.prototype.indexOf.call(edit.childNodes, prev);
  s.removeAllRanges();
  s.addRange(range);
  if (!document.execCommand('insertHTML', false, merged.outerHTML)) {
    s.removeAllRanges();
    s.addRange(caret);
    return;
  }
  event.preventDefault();
  const inserted = edit.childNodes[index];
  if (!inserted) return;
  const walker = document.createTreeWalker(inserted, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  while (walker.nextNode()) {
    const text = walker.currentNode;
    if (remaining <= text.length) {
      s.collapse(text, remaining);
      return;
    }
    remaining -= text.length;
  }
}
