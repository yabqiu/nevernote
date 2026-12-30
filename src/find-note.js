import { revealCode } from './code-folds.js';
function matchRanges(edit, pattern, firstOnly = false) {
  const ranges = [];
  // Map visible text back to DOM ranges across inline formatting, without editing note HTML.
  const nodes = [];
  let text = '';
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.length) nodes.push({ node, start: text.length });
      text += node.data;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches('br,img,[data-flow],.mermaidSource,[hidden]')) {
      text += '\n';
      return;
    }
    const block = node.matches('p,div,h1,h2,h3,h4,h5,h6,li,td,th,pre,blockquote,hr');
    if (block) text += '\n';
    node.childNodes.forEach(visit);
    if (block) text += '\n';
  }
  visit(edit);
  let i = 0;
  for (const match of text.matchAll(pattern)) {
    const end = match.index + match[0].length;
    while (nodes[i + 1]?.start <= match.index) i++;
    const r = document.createRange();
    r.setStart(nodes[i].node, match.index - nodes[i].start);
    while (nodes[i + 1]?.start < end) i++;
    r.setEnd(nodes[i].node, end - nodes[i].start);
    ranges.push(r);
    if (firstOnly) break;
  }
  return ranges;
}

export function setupFind(edit) {
  const bar = document.getElementById('noteFind');
  const field = document.getElementById('findText');
  const count = bar.querySelector('output');
  const [prev, next, dismiss] = bar.querySelectorAll('button');
  let hits = [],
    index = 0,
    restore;
  function clear() {
    CSS.highlights?.delete('note-matches');
    CSS.highlights?.delete('note-current');
  }
  function navigate(delta, scroll = true) {
    prev.disabled = next.disabled = !hits.length;
    index = hits.length ? (index + delta + hits.length) % hits.length : 0;
    count.textContent = !field.value
      ? ''
      : hits.length
        ? index + 1 + ' / ' + hits.length
        : 'No matches';
    if (!hits.length) {
      bar.classList.remove('atBottom');
      return;
    }
    const match = hits[index];
    revealCode(match.startContainer);
    if (CSS.highlights) CSS.highlights.set('note-current', new Highlight(match));
    if (!scroll) return;
    const box = edit.getBoundingClientRect(),
      rect = match.getBoundingClientRect();
    if (rect.top < box.top || rect.bottom > box.bottom)
      edit.scrollTop += (rect.top - box.top - box.height / 2) / (parseFloat(edit.style.zoom) || 1);
    if (rect.left < box.left || rect.right > box.right)
      edit.scrollLeft += (rect.left - box.left - box.width / 2) / (parseFloat(edit.style.zoom) || 1);
    // Move the overlay instead of shifting the document when a hit is behind it.
    const overlay = bar.getBoundingClientRect();
    if (Array.from(match.getClientRects()).some(r =>
      r.right > overlay.left && r.left < overlay.right &&
      r.bottom > overlay.top && r.top < overlay.bottom))
      bar.classList.toggle('atBottom');
  }
  function search(reset = true, scroll = reset) {
    clear();
    hits = [];
    if (reset) index = 0;
    if (field.value) {
      const pattern = new RegExp(field.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
      hits = matchRanges(edit,pattern);
      if (CSS.highlights) {
        const layer = new Highlight();
        for (const r of hits) layer.add(r);
        CSS.highlights.set('note-matches', layer);
      }
    }
    navigate(0, scroll);
  }
  const observer = new MutationObserver(() => search(false));
  function close(returnFocus = false) {
    if (bar.hidden) return;
    const hadFocus = bar.contains(document.activeElement);
    bar.hidden = true;
    observer.disconnect();
    clear();
    hits = [];
    if (returnFocus && hadFocus)
      restore?.focus({ preventScroll: true });
  }
  field.oninput = () => search();
  prev.onclick = () => navigate(-1);
  next.onclick = () => navigate(1);
  dismiss.onclick = () => close(true);
  document.addEventListener('keydown', (e) => {
    if (bar.hidden || e.isComposing || document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.target === field && e.key === 'Enter') {
      e.preventDefault();
      navigate(e.shiftKey ? -1 : 1);
    }
  });
  function open() {
    clearResult();
    if (bar.hidden) {
      restore = document.activeElement;
      const selection = getSelection();
      if (
        edit.contains(selection.anchorNode) &&
        !selection.isCollapsed &&
        !selection.toString().includes('\n')
      )
        field.value = selection.toString();
      bar.hidden = false;
      observer.observe(edit, { subtree: true, characterData: true, childList: true });
    }
    field.focus({preventScroll:true});
    field.select();
    search(true, false);
  }
  let timer;
  function clearResult() {
    clearTimeout(timer);
    CSS.highlights?.delete('search-result');
  }
  function locate(pattern) {
    clearResult();
    if (!pattern) return;
    close();
    const [hit] = matchRanges(edit, pattern, true);
    if (!hit) return;
    revealCode(hit.startContainer);
    const box = edit.getBoundingClientRect();
    const rect = hit.getBoundingClientRect();
    const zoom = parseFloat(edit.style.zoom) || 1;
    edit.scrollTop += (rect.top - box.top - box.height / 3) / zoom;
    const pre = hit.startContainer.parentElement.closest('pre');
    if (pre) pre.scrollLeft += (rect.left - pre.getBoundingClientRect().left - 64) / zoom;
    if (CSS.highlights) CSS.highlights.set('search-result', new Highlight(hit));
    timer = setTimeout(clearResult, 3500);
  }
  edit.addEventListener('input',clearResult);
  return { open, close, locate, clearResult };
}
