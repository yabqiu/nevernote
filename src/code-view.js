import { codeFolds } from './code-folds.js';
import { toast } from './feedback.js';
// View-only controls and gutters stay outside the note and its undo stack.
export function codeView(edit, populate, change, copy) {
  const $ = id => document.getElementById(id);
  const tools = $('codeTools'), button = $('copyCode'), select = $('codeLabel');
  const collapse = tools.querySelector('.codeCollapse');
  collapse.onmousedown = e => e.preventDefault();
  collapse.onclick = () => folds.control(block)?.click();
  const gutter = $('lineGutter');
  const pane = $('notePane');
  let block, timer, frame;
  function reset() {
    clearTimeout(timer);
    button.className = '';
    button.title = 'Copy code';
  }
  function hide() {
    select.picker?.close();
    block = null;
    tools.hidden = true;
    reset();
  }
  function position() {
    if (!block || !edit.contains(block)) return hide();
    const rect = block.getBoundingClientRect(), area = edit.getBoundingClientRect();
    const top = Math.max(rect.top,area.top) + Math.min(7, Math.max(0,(rect.height-28)/2));
    const right = Math.min(rect.right,area.left + edit.clientWidth) - 7;
    const available = right - Math.max(rect.left,area.left) - 7;
    if (available < 40 || top + 28 > Math.min(rect.bottom, area.bottom)) return hide();
    const control = folds.control(block);
    collapse.hidden = !control;
    if (control) {
      const expanded = control.getAttribute('aria-expanded');
      collapse.title = expanded === 'true' ? 'Collapse code block' : 'Expand code block';
      collapse.setAttribute('aria-label', collapse.title);
      collapse.setAttribute('aria-expanded', expanded);
    }
    tools.style.right = innerWidth - right + 'px';
    tools.style.maxWidth = available + 'px';
    tools.style.top = top + 'px';
    tools.hidden = false;
  }
  function hover(e) {
    if (select.picker || tools.contains(e.target)) return;
    const pre = e.target.closest('pre');
    if (!pre || !edit.contains(pre)) return hide();
    if (pre === block) return;
    reset();
    block = pre;
    populate(select,pre);
    position();
  }
  select.onchange = () => {
    if (!block || !edit.contains(block)) return hide();
    const pre = block;
    const scroll = edit.scrollTop;
    const lang = change(pre,select.value);
    edit.scrollTop = scroll;
    select.value = lang;
    position();
  };
  edit.addEventListener('dblclick', e => {
    const pre = e.target.closest('pre');
    if (!pre) return;
    e.preventDefault();
    hide();
    getSelection().collapse(pre,0);
    $('code').click();
  });
  document.addEventListener('pointerover',hover);
  edit.addEventListener('pointermove',e => { if (!block) hover(e); });
  document.documentElement.addEventListener('pointerleave',hide);
  window.addEventListener('blur',hide);
  button.onmousedown = e => e.preventDefault();
  button.onclick = async () => {
    const pre = block;
    if (!pre || !edit.contains(pre)) return hide();
    reset();
    const copied = await copy(pre);
    if (pre !== block) return;
    button.className = copied ? 'copied' : 'failed';
    button.title = copied ? 'Copied' : 'Copy failed';
    if (!copied) toast('Could not copy code.', true);
    timer = setTimeout(reset,1400);
  };

  const folds = codeFolds(edit, pane, schedule);
  function schedule() {
    if (!frame)
      frame = requestAnimationFrame(draw);
  }
  function draw() {
    frame = 0;
    folds.draw();
    if (block) position();
    gutter.replaceChildren();
    if (pane.hidden || !pane.classList.contains('codeNumbers')) return;
    const area = edit.getBoundingClientRect(), output = document.createDocumentFragment();
    for (const pre of edit.querySelectorAll('pre')) {
      const box = pre.getBoundingClientRect();
      if (box.bottom <= area.top || box.top >= area.bottom) continue;
      const lines = document.createElement('div');
      lines.style.left = box.left + 'px';
      lines.style.top = Math.max(area.top,box.top) + 'px';
      lines.style.height = Math.min(area.bottom,box.bottom) - Math.max(area.top,box.top) + 'px';
      const zoom = parseFloat(edit.style.zoom) || 1;
      const offset = box.top - Math.max(area.top,box.top) + parseFloat(getComputedStyle(pre).paddingTop)*zoom;
      const lineHeight = parseFloat(getComputedStyle(pre).lineHeight)*zoom;
      lines.style.lineHeight = lineHeight + 'px';
      const range = document.createRange();
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      let number = 1, start = true, last = offset - lineHeight;
      scan: while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.nodeName === 'BR') { number++; start = true; continue; }
        if (node.nodeType !== Node.TEXT_NODE) continue;
        for (let i = 0; i < node.length;) {
          if (start) {
            range.setStart(node,i);
            range.setEnd(node,i+1);
            const rect = range.getClientRects()[0];
            const y = rect ? rect.top - Math.max(area.top,box.top) + (rect.height-lineHeight)/2 : last + lineHeight;
            if (y > Math.min(area.bottom,box.bottom) - Math.max(area.top,box.top)) break scan;
            if (y + lineHeight >= 0) {
              const label = document.createElement('span');
              label.style.top = y + 'px';
              label.textContent = number;
              lines.append(label);
            }
            last = y;
            start = false;
          }
          const end = node.data.indexOf('\n',i);
          if (end < 0) break;
          number++;
          start = true;
          i = end+1;
        }
      }
      output.append(lines);
    }
    gutter.append(output);
  }
  new MutationObserver(schedule).observe(pane,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','hidden','style','data-code-limit']});
  new MutationObserver(schedule).observe(document.documentElement,{attributeFilter:['style']});
  new ResizeObserver(schedule).observe(edit);
  edit.addEventListener('scroll',()=>{ select.picker?.close(); schedule(); },true);
  edit.addEventListener('load',schedule,true);
  window.addEventListener('resize',schedule);
}
