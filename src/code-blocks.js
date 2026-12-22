import { terraform, isTerraform } from './terraform.js';
import { setupFormat } from './format-code.js';
import hl from 'highlight.js/lib/common';
import scala from 'highlight.js/lib/languages/scala';
hl.registerLanguage('scala', scala);
hl.registerLanguage('terraform', terraform);

export function codeLanguage(pre) {
  const code = pre.querySelector('code');
  return code
    ? code.className.match(/language-([\w+#.-]+)/)?.[1] || 'plaintext'
    : pre.dataset.language || 'plaintext';
}

export function highlight(pre, language, source) {
  const code = document.createElement('code');
  code.className = 'language-' + language;
  if (hl.getLanguage(language)) code.innerHTML = hl.highlight(source, { language }).value;
  else code.textContent = source;
  if (!source) code.append(document.createElement('br'));
  pre.replaceChildren(code);
}

// WebKit mixes bare inline runs with paragraphs and BR-delimited soft lines.
function* fenceRows(edit) {
  let first, last, text = '';
  function row() {
    const result = { first, last, text: text.replace(/\u00a0/g, ' ').replace(/\u200b/g, '') };
    first = last = null;
    text = '';
    return result;
  }
  const unsafe = 'div,p,table,img,input,pre,svg,video,[contenteditable=false],a[data-attachment]';
  for (const node of Array.from(edit.childNodes)) {
    if (node.nodeName === 'BR') {
      first ??= node;
      last = node;
      yield row();
      continue;
    }
    const paragraph = node.matches?.('div:not([class]),p');
    const inline = node.nodeType === Node.TEXT_NODE || node.matches?.('span,font,b,strong,i,em,u,s,a,code');
    const plain = (paragraph || inline) && !node.matches?.('[contenteditable=false],a[data-attachment]') &&
      !node.querySelector?.(unsafe);
    if ((!plain || paragraph) && first) yield row();
    if (!plain) {
      yield null;
      continue;
    }
    first ??= node;
    last = node;
    if (node.querySelector?.('br')) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const part = walker.currentNode;
        if (part.nodeName === 'BR') text += '\n';
        if (part.nodeType === Node.TEXT_NODE) text += part.data;
      }
      // A final BR holds the caret in an empty block or after a soft break.
      if (paragraph && node.lastChild?.nodeName === 'BR') text = text.slice(0, -1);
    } else text += node.textContent;
    if (paragraph) yield row();
  }
  if (first) yield row();
}

const openingFence = /^[ \t]*```[ \t]*([\w+#.-]*)[ \t]*$/;
function fences(edit, selection, inlineNode = null) {
  if (!edit.textContent.includes('```')) return false;
  let start, language, lines, changed = false;
  for (const row of fenceRows(edit)) {
    if (!row) {
      start = null;
      continue;
    }
    const parts = row.text.split(/\r?\n/);
    if (!start) {
      const match = parts[0].match(openingFence);
      if (match) {
        start = row.first;
        language = match[1] || 'plaintext';
        lines = [];
        parts.shift();
      }
    }
    if (inlineNode) {
      if (row.last.contains(inlineNode) || row.first.contains(inlineNode)) return !!start;
    }
    if (!start) continue;
    const closing = parts.findIndex(line => line.trim() === '```');
    if (closing === -1) {
      lines.push(...parts);
      continue;
    }
    // Never consume unrelated text following a closing fence in the same paragraph.
    if (closing !== parts.length - 1) {
      start = null;
      continue;
    }
    lines.push(...parts.slice(0, closing));
    const block = document.createRange();
    block.setStartBefore(start);
    block.setEndAfter(row.last);
    const inside = selection && selection.startContainer !== edit &&
      block.intersectsNode(selection.startContainer);
    if (!inlineNode && !inside) {
      const pre = document.createElement('pre');
      highlight(pre, language, lines.join('\n'));
      block.deleteContents();
      block.insertNode(pre);
      if (!pre.nextSibling) pre.insertAdjacentHTML('afterend', '<p><br></p>');
      changed = true;
    }
    start = null;
  }
  return changed;
}

// Paint over stale token colors without replacing any editable nodes. This keeps
// WebKit's caret, composition range and native undo history intact while typing.
const colors = ['base', 'keyword', 'string', 'number', 'comment'];
function clearLive() {
  for (const color of colors) CSS.highlights?.delete('live-' + color);
}
function paintLive(pre) {
  clearLive();
  const language = pre.dataset.language;
  if (!CSS.highlights || !hl.getLanguage(language)) return;
  const layers = colors.map((name) => {
    const layer = new Highlight();
    CSS.highlights.set('live-' + name, layer);
    return layer;
  });
  // A line break inserted by the editor may be a BR instead of a newline.
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const parts = [];
  let source = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeName === 'BR') source += '\n';
    if (node.nodeType !== Node.TEXT_NODE) continue;
    parts.push({ node, start: source.length });
    source += node.data;
  }
  const parsed = document.createElement('code');
  parsed.innerHTML = hl.highlight(source, { language }).value;
  const tokens = document.createTreeWalker(parsed, NodeFilter.SHOW_TEXT);
  let offset = 0,
    index = 0;
  for (let token = tokens.nextNode(); token; token = tokens.nextNode()) {
    const end = offset + token.length;
    const parent = token.parentElement;
    const layer = parent.closest('.hljs-comment')
      ? 4
      : parent.closest('.hljs-keyword,.hljs-type')
        ? 1
        : parent.closest('.hljs-string,.hljs-title')
          ? 2
          : parent.closest('.hljs-number,.hljs-built_in')
            ? 3
            : 0;
    while (index < parts.length) {
      const { node, start } = parts[index];
      if (start >= end) break;
      const from = Math.max(0, offset - start),
        to = Math.min(node.length, end - start);
      if (from < to) {
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        layers[layer].add(range);
      }
      if (start + node.length > end) break;
      index++;
    }
    offset = end;
  }
}

// Keep the control outside contenteditable so it never enters the note or its undo history.
function setupCodeCopy(edit) {
  const button = document.getElementById('copyCode');
  let block, timer;
  function reset() {
    clearTimeout(timer);
    button.className = '';
    button.title = 'Copy code';
  }
  function hide() {
    block = null;
    button.hidden = true;
    reset();
  }
  function hover(e) {
    if (button.contains(e.target)) return;
    const pre = e.target.closest('pre');
    if (!pre || !edit.contains(pre)) {
      if (block) hide();
      return;
    }
    if (pre === block) return;
    hide();
    const rect = pre.getBoundingClientRect();
    const area = edit.getBoundingClientRect();
    const top = Math.max(rect.top, area.top) + 6;
    if (top + 28 > Math.min(rect.bottom, area.bottom)) return;
    block = pre;
    button.style.left = Math.min(rect.right, area.right) - 34 + 'px';
    button.style.top = top + 'px';
    button.hidden = false;
  }
  document.addEventListener('pointerover', hover);
  edit.addEventListener('pointermove', e => { if (!block) hover(e); });
  document.documentElement.addEventListener('pointerleave', hide);
  edit.addEventListener('scroll', hide);
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
  new MutationObserver(() => {
    if (block && (!edit.contains(block) || !block.getClientRects().length)) hide();
  }).observe(document.getElementById('notePane'), {childList:true, subtree:true, attributes:true, attributeFilter:['hidden']});
  button.onmousedown = e => e.preventDefault();
  button.onclick = async () => {
    const pre = block;
    if (!pre || !edit.contains(pre)) return hide();
    const text = pre.innerText.replace(/\n$/, m => pre.lastChild?.nodeName === 'BR' ? '' : m);
    reset();
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // Local WebViews may not expose the async Clipboard API.
      const copy = e => {
        e.clipboardData.setData('text/plain', text);
        e.preventDefault();
        copied = true;
      };
      document.addEventListener('copy', copy);
      try { document.execCommand('copy'); }
      finally { document.removeEventListener('copy', copy); }
    }
    if (pre !== block) return;
    button.className = copied ? 'copied' : 'failed';
    button.title = copied ? 'Copied' : 'Copy failed';
    timer = setTimeout(reset, 1400);
  };
}

function inlineCode(edit, event) {
  if (event.isComposing || event.inputType !== 'insertText' || event.data !== '`') return;
  const selection = getSelection();
  const node = selection.anchorNode;
  if (!selection.isCollapsed || node?.nodeType !== Node.TEXT_NODE ||
      !edit.contains(node) || node.parentElement.closest('pre,code,[contenteditable=false]')) return;
  const end = selection.anchorOffset;
  const match = node.data.slice(0, end).match(/(?<![`\\])`([^`\r\n]+)`$/);
  if (!match || !match[1].trim() || node.data[end] === '`') return;

  // Backticks inside an unfinished fenced block belong to its source.
  if (fences(edit, null, node)) return;
  const code = document.createElement('code');
  code.textContent = match[1];
  selection.setBaseAndExtent(node, match.index, node, end);
  // A zero-width caret stop keeps subsequent typing outside the code run.
  if (!document.execCommand('insertHTML', false, code.outerHTML + '\u200b'))
    selection.collapse(node, end);
}

export function codeBlocks(edit, save) {
  edit.addEventListener('input', event => inlineCode(edit, event), true);
  setupCodeCopy(edit);
  let dirty = null,
    updating = false;
  function current() {
    const node = getSelection().anchorNode;
    return (node?.nodeType === 1 ? node : node?.parentElement)?.closest('pre');
  }
  function refresh() {
    const selection = getSelection();
    const inside =
      document.activeElement === edit &&
      selection.rangeCount &&
      edit.contains(selection.anchorNode);
    if (inside && !selection.isCollapsed) return;
    let changed = false;
    if (dirty && (!inside || current() !== dirty)) {
      if (edit.contains(dirty)) {
        const language = dirty.dataset.language || 'plaintext';
        highlight(
          dirty,
          language,
          dirty.innerText.replace(/\n$/, (m) => (dirty.lastChild?.nodeName === 'BR' ? '' : m)),
        );
        changed = true;
      }
      clearLive();
      dirty = null;
    }
    if (fences(edit, inside ? selection.getRangeAt(0) : null) || changed) save();
  }
  function markDirty() {
    if (updating) return;
    const pre = current();
    if (!pre || !edit.contains(pre)) return;
    pre.dataset.language = codeLanguage(pre);
    dirty = pre;
  }
  edit.addEventListener('beforeinput', markDirty);
  function updateLive(event) {
    if (updating) return;
    if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
      if (!dirty && current()?.querySelector('code')) return;
    }
    markDirty();
    if (!event.isComposing && dirty && current() === dirty) paintLive(dirty);
  }
  edit.addEventListener('input', updateLive);
  edit.addEventListener('compositionend', updateLive);
  edit.addEventListener('blur', refresh);
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === edit) refresh();
  });
  edit.addEventListener('keydown', (e) => {
    const pre = current();
    if (!pre || e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      document.execCommand('insertLineBreak');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (!pre.nextSibling) pre.insertAdjacentHTML('afterend', '<p><br></p>');
      getSelection().collapse(pre.nextSibling, 0);
    } else if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      document.execCommand('insertText', false, '    ');
    }
  });
  // Do not re-highlight dialog edits on blur. That would detach WebKit's undo nodes.
  return (apply) => {
    updating = true;
    try {
      apply();
    } finally {
      updating = false;
    }
  };
}

// Short examples often score higher in unrelated grammars. Prefer distinctive
// declarations, then let highlight.js compare the locally bundled languages.
function detectLanguage(text) {
  const sample = text.slice(0, 6000);
  if (!sample.trim()) return 'plaintext';
  if (isTerraform(sample)) return 'terraform';
  if (/^\s*(?:(?:case\s+)?object\s+\w+|case\s+class\s+\w+|(?:import|package)\s+scala\.|@main\s+def\s+|def\s+\w+\([^)]*\)\s*(?::[^\n=]+)?\s*=)/m.test(sample)) return 'scala';
  if (/^\s*(?:select\s+.+?\s+from\b|insert\s+into\b|create\s+table\b|update\s+\S+\s+set\b|delete\s+from\b)/is.test(sample)) return 'sql';
  if (/\b(?:using System\b|Console\.WriteLine\s*\(|namespace\s+\w+\s*;)/.test(sample)) return 'csharp';
  if (/^\s*<(?:!doctype\s+html|html\b)/i.test(sample)) return 'html';
  if (/^\s*<(?:\?xml\s|!--|[\w:.-]+[\s/>])/i.test(sample)) return 'xml';
  if (/^\s*(?:async\s+)?def\s+\w+\s*\(.*\).*:\s*(?:#.*)?$/m.test(sample)) return 'python';
  if (/^\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+\s*\(/m.test(sample)) return 'rust';
  if (/\bstd::|#\s*include\s*<(?:iostream|vector|string|map)>/.test(sample)) return 'cpp';
  if (/^\s*#\s*include\s*<\w+\.h>|^\s*int\s+main\s*\(/m.test(sample)) return 'c';
  if (/\b(?:public\s+class\s+\w+|System\.out\.print|import\s+java\.)/.test(sample)) return 'java';
  if (/^\s*(?:export\s+)?(?:const|let|var)\s+\w+\s*=|\bconsole\.log\(/m.test(sample))
    return 'javascript';
  if (/^\s*[{[]/.test(sample)) {
    try {
      JSON.parse(sample);
      return 'json';
    } catch {
      // An incomplete object may still be valid in another language.
    }
  }
  const guess = hl.highlightAuto(sample);
  return guess.relevance >= 2 && guess.language ? guess.language : 'plaintext';
}

export function setupCodeEditor(existing) {
  const field = document.getElementById('source');
  const select = document.getElementById('lang');
  const preview = document.getElementById('codePreview');
  const status = document.getElementById('codeDetection');
  const code = existing?.querySelector('code');
  const language =
    existing && (code?.className.includes('language-') || existing.dataset.language)
      ? codeLanguage(existing)
      : 'auto';
  const languages = [...hl.listLanguages(), 'html'].sort();
  if (language !== 'auto' && !languages.includes(language)) languages.unshift(language);
  select.add(new Option('Auto-detect', 'auto'));
  for (const lang of languages) select.add(new Option(lang, lang));
  select.value = language;
  field.value = code?.textContent ?? existing?.innerText ?? '';
  let timer, detected, lastSource;
  function resolve() {
    if (select.value !== 'auto') return select.value;
    if (lastSource !== field.value) {
      lastSource = field.value;
      detected = detectLanguage(lastSource);
    }
    return detected;
  }
  function align() {
    preview.scrollTop = field.scrollTop;
    preview.scrollLeft = field.scrollLeft;
  }
  function paint() {
    clearTimeout(timer);
    const lang = resolve();
    status.textContent =
      select.value !== 'auto'
        ? ''
        : !field.value.trim()
          ? 'Type or paste code'
          : lang === 'plaintext'
            ? 'No match · Plain text'
            : 'Detected: ' + lang;
    renderTokens(lang);
  }
  function renderTokens(lang) {
    if (lang !== 'plaintext' && hl.getLanguage(lang))
      preview.innerHTML = hl.highlight(field.value, { language: lang }).value;
    else preview.textContent = field.value;
    preview.append('\n');
    align();
  }
  field.onscroll = align;
  field.oninput = () => {
    if (select.value !== 'auto') return paint();
    clearTimeout(timer);
    renderTokens(detected || 'plaintext');
    timer = setTimeout(paint, 150);
  };
  select.onchange = paint;
  setupFormat(field, resolve, paint, status);
  document
    .getElementById('modal')
    .addEventListener('close', () => clearTimeout(timer), { once: true });
  paint();
  field.focus();
  return resolve;
}
