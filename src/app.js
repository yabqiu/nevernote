import { overview } from './overview.js';
import { mergeSoftLines } from './soft-breaks.js';
import { setupFind } from './find-note.js';
import { formatReply } from './format-code.js';
import { importMarkdown } from './markdown-import.js';
import { tableTools } from './tables.js';
import { prepareFlow, diagramDialog } from './mermaid-editor.js';
import { matchesTags, parseSearch, searchResult } from './search.js';
import { imageResize, imageCaret } from './images.js';
import { preferences } from './preferences.js';
import { createTags, searchTags, tagQuery } from './tags.js';
import { codeBlocks, codeLanguage, setupCodeEditor, highlight as highlightCode } from './code-blocks.js';
document.addEventListener('contextmenu', (event) => event.preventDefault(), true);
import clean from 'dompurify';
import { marked } from 'marked';
const $ = (id) => document.getElementById(id),
  edit = $('edit'),
  modal = $('modal'),
  status = $('state');
const standalone = window.standaloneNote;
let notes = {},
  id = standalone,
  ready = false,
  range;
// Keep the bar mounted while focus moves between the editor and its controls.
const bar = $('bar');
const editingSurface = '#edit, #bar, #blocks, #imageFrame, #tablePicker, #tableTools';
let pickingCaret = false;
function updateToolbar() {
  if (pickingCaret || (modal.open && !bar.hidden)) return;
  bar.hidden = !document.activeElement.closest(editingSurface);
  if (bar.hidden) closeSize();
}
document.addEventListener(
  'pointerdown',
  (e) => {
    // Wait until the initial click places the caret before moving the text.
    pickingCaret = bar.hidden && edit.contains(e.target);
    if (!e.target.closest(editingSurface) && !modal.open) bar.hidden = true;
  },
  true,
);
function finishCaret() {
  if (!pickingCaret) return;
  pickingCaret = false;
  requestAnimationFrame(updateToolbar);
}
document.addEventListener('pointerup', finishCaret, true);
document.addEventListener('pointercancel', finishCaret, true);
document.addEventListener('focusin', updateToolbar);
document.addEventListener('focusout', () => requestAnimationFrame(updateToolbar));
modal.addEventListener('close', updateToolbar);
// WebKit doesn't focus toolbar buttons on click. Preserve the editing selection.
bar.addEventListener('mousedown', (e) => {
  if (e.target.closest('button')) e.preventDefault();
});
const send = (op, extra = {}) => window.ipc.postMessage(JSON.stringify({ op, ...extra }));
const live = () =>
  Object.keys(notes)
    .filter((k) => !notes[k].deleted)
    .sort((a, b) => notes[b].time - notes[a].time);
const existingTags = () => live().map((k) => notes[k].tags);
const tagEditor = createTags(existingTags, save);
function openNote(key) {
  send('openNote', { id: key, title: notes[key].title || 'Untitled' });
}
const deleteSelected = document.createElement('button');
deleteSelected.className = 'deleteNote';
deleteSelected.title = 'Delete note';
deleteSelected.setAttribute('aria-label', 'Delete note');
deleteSelected.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>';
function bindNote(row, title, key) {
  // Keep the first click's target mounted for WebKit's native dblclick.
  row.dataset.key = key;
  title.ondblclick = () => openNote(key);
  const remove = deleteSelected.cloneNode(true);
  remove.onclick = () => confirmDelete(key);
  row.append(remove);
}
function selectRow(key, button) {
  // WebKit can keep the editable selection alive across a sidebar click.
  button.focus({ preventScroll: true });
  getSelection().removeAllRanges();
  range = null;
  if (key !== id) select(key, false);
  for (const row of $('list').children) {
    const selected = row.dataset.key === key;
    row.classList.toggle(row.matches('.result') ? 'selected' : 'active', selected);
  }
}
function listTimestamp(note) {
  return note.modifiedAt === null || !Number.isFinite(note.time) ? note.createdAt : note.time;
}
// Keep the outgoing row only for the visual transition. Saving never waits for it.
let outgoingRow, focusAfterDelete;
function animateRemoval(list, row, index) {
  const height = row.getBoundingClientRect().height;
  if (!height || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  row.classList.remove('active', 'selected');
  row.inert = true;
  row.setAttribute('aria-hidden', 'true');
  row.classList.add('removing');
  row.querySelector('.deleteNote')?.remove();
  outgoingRow = { row, index, height, query: list.dataset.query, sort: list.dataset.sort };
}
function finishRemoval(list) {
  if (!outgoingRow) return;
  const { row, index, height, query, sort } = outgoingRow;
  outgoingRow = null;
  if (query !== list.dataset.query || sort !== list.dataset.sort) return;
  list.insertBefore(row, list.children[index] || null);
  const animation = row.animate([
    { height: height + 'px', opacity: 1, transform: 'translateX(0)' },
    { height: height + 'px', opacity: 0, transform: 'translateX(-10px)', offset: 0.45 },
    { height: '0px', opacity: 0, paddingBlock: '0px' },
  ], { duration: 240, easing: 'ease-in-out', fill: 'forwards' });
  animation.onfinish = animation.oncancel = () => row.remove();
}
function render(matches) {
  if (standalone) return;
  const keys = live();
  const sort = $('sortNotes').value;
  if (sort === 'title' || sort === 'titleDesc') {
    const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
    const direction = sort === 'title' ? 1 : -1;
    keys.sort((a, b) => direction * collator.compare(
      notes[a].title || 'Untitled', notes[b].title || 'Untitled',
    ));
  } else if (sort !== 'recent') {
    const date = sort.startsWith('created')
      ? (note) => note.createdAt
      : listTimestamp;
    const direction = sort.endsWith('Asc') ? 1 : -1;
    keys.sort((a, b) => {
      const x = date(notes[a]), y = date(notes[b]);
      if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : 0;
      if (!Number.isFinite(y)) return -1;
      return direction * (x - y);
    });
  }
  const q = $('search').value.trim().toLowerCase();
  const search = q ? parseSearch(q) : null;
  if (search?.titlePattern && !matches) {
    send('search', { query: q, words: search.words, titles: search.titles });
    return;
  }
  const list = $('list');
  const scroll = list.dataset.query === q && list.dataset.sort === sort ? list.scrollTop : 0;
  list.dataset.sort = sort;
  list.dataset.query = q;
  list.replaceChildren();
  for (const k of keys) {
    const n = notes[k];
    if (q && (!search || (matches && !matches.has(k)) || !matchesTags(n, search.tags))) continue;
    if (search?.titlePattern) {
      const row = searchResult(n, search, event => selectRow(k, event.currentTarget), k === id);
      bindNote(row, row.querySelector('b').parentElement, k);
      list.append(row);
      continue;
    }
    const btn = document.createElement('button');
    btn.innerHTML = '<b></b><small></small><small></small>';
    btn.children[0].textContent = n.title || 'Untitled';
    btn.children[1].textContent = n.text.slice(0, 90) || 'Empty note';
    const listDate = listTimestamp(n);
    btn.children[2].textContent = Number.isFinite(listDate)
      ? new Date(listDate).toLocaleDateString('en-US')
      : 'Unknown';
    btn.onclick = () => selectRow(k, btn);
    const row = document.createElement('div');
    row.append(btn);
    bindNote(row, btn, k);
    if (k === id) row.className = 'active';
    list.append(row);
  }
  const total = list.children.length;
  // Full-text search can finish asynchronously. Focus the newly rendered row by ID.
  const target = focusAfterDelete && focusAfterDelete === id
    ? list.querySelector('.active b, .selected b')?.closest('button') : null;
  focusAfterDelete = null;
  finishRemoval(list);
  list.scrollTop = scroll;
  if (target) {
    target.focus({ preventScroll: true });
    revealCurrentNote();
  }
  $('count').textContent = q
    ? total + (total === 1 ? ' result' : ' results')
    : 'Notes · ' + total;
}
window.createNote = () => {
  if (!ready || standalone || document.body.inert || document.querySelector('dialog[open]')) return;
  document.activeElement?.blur();
  add();
  save();
};
$('newNote').onclick = window.createNote;
imageCaret(edit);
const clearImage = imageResize(edit, save);
const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
function showDates(note) {
  for (const [name, value] of [
    ['createdAt', note.createdAt],
    // Imported notes can have a sync timestamp but no known modification date.
    ['modifiedAt', note.modifiedAt === null ? null : note.time],
  ]) {
    const el = $(name);
    const date = new Date(value);
    const known = Number.isFinite(value) && Number.isFinite(date.getTime());
    if (name === 'modifiedAt') el.parentElement.hidden = !known;
    if (!known) {
      el.textContent = 'Unknown';
      el.removeAttribute('datetime');
      el.title = 'No date recorded';
      continue;
    }
    el.dateTime = date.toISOString();
    el.textContent = dateFormat.format(date);
    el.title = date.toLocaleString('en-US');
  }
}
const noteHeader = status.parentElement;
function returnHome() {
  if (standalone || !ready) return;
  noteFind.close();
  clearImage();
  closePicker();
  closeSize();
  $('blocks').hidden = true;
  range = null;
  id = null;
  for (const row of $('list').children) row.classList.remove('active', 'selected');
  showOverview(false);
  $('overview').scrollTop = 0;
  $('overview').focus({ preventScroll: true });
}
$('count').onclick = returnHome;
function showOverview(refreshList = true) {
  $('notePane').hidden = true;
  $('overview').hidden = false;
  $('overviewHeader').append(status);
  const entries = live().map(key => {
    const note = notes[key];
    return { key, title: note.title, tags: note.tags, date: listTimestamp(note) };
  });
  overview(entries, key => {
    $('search').value = '';
    select(key);
    revealCurrentNote();
  }, label => {
    showSidebar(true);
    $('search').value = tagQuery(label);
    render();
  });
  if (refreshList) render();
}
function select(k, refresh = true) {
  $('overview').hidden = true;
  $('notePane').hidden = false;
  noteHeader.append(status);
  noteFind.close();
  clearImage();
  id = k;
  range = null;
  $('heading').value = 'p';
  showList('');
  showSize($('editorSize').value);
  const n = notes[k];
  showDates(n);
  $('title').value = n.title;
  tagEditor.reset(n.tags);
  $('blocks').hidden = true;
  // Older releases stored rendered HTML alongside optional Markdown.
  edit.innerHTML = sanitize(n.html || marked.parse(n.markdown || ''));
  edit.scrollTop = 0;
  if (refresh) render();
}
window.markdownHover = hovering => {
  $('list').classList.toggle('markdownDrop', hovering && !modal.open);
  $('markdownFile')?.classList.toggle('dragging', hovering);
};
// Some drag sources deliver a WebView File instead of a native Finder path.
const noteList = $('list');
noteList.ondragover = event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  window.markdownHover(true);
};
noteList.ondragleave = event => {
  if (!noteList.contains(event.relatedTarget)) window.markdownHover(false);
};
noteList.ondrop = async event => {
  event.preventDefault();
  window.markdownHover(false);
  const files = Array.from(event.dataTransfer.files);
  if (!files.length || !files.every(f => /\.(md|markdown|mdown)$/i.test(f.name))) return;
  window.dropMarkdown(await Promise.all(files.map(async file => {
    try { return {name:file.name, text:await file.text()}; }
    catch { return {name:file.name, error:true}; }
  })));
};
window.dropMarkdown = data => {
  window.markdownHover(false);
  if (!$('modal').open) window.openMarkdownImport();
  const picker = document.querySelector('#modal[open] #markdownFile');
  if (!picker) return;
  picker.classList.remove('dragging');
  window.markdownReply(data, false);
};
window.openMarkdownImport = () => {
  if (!ready || document.querySelector('dialog[open]')) return;
  importMarkdown(dialog, sanitize, dateFormat, prefs.defaultImportTags, batch => {
    const imported = {};
    for (const note of batch) {
      const key = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      note.time = note.modifiedAt ?? note.createdAt ?? Date.now();
      imported[key] = note;
    }
    const first = Object.keys(imported)[0];
    Object.assign(notes, imported);
    status.textContent = 'Saving…';
    send('save', { notes: imported });
    if (standalone) openNote(first);
    else {
      document.activeElement.blur();
      getSelection().removeAllRanges();
      updateToolbar();
      $('search').value = '';
      select(first);
    }
  });
};
function add() {
  $('search').value = '';
  const k = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  const now = Date.now();
  notes[k] = { createdAt: now, time: now, title: '', tags: '', text: '', html: '' };
  select(k);
  $('title').focus();
}
function sanitize(html) {
  const box = document.createElement('div');
  box.innerHTML = clean.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'iframe', 'audio', 'video'],
  });
  for (const input of box.querySelectorAll('input')) {
    if (input.type !== 'checkbox') input.remove();
    else input.disabled = false;
  }
  // Early versions only identified flowchart steps through their inline styles.
  for (const node of box.querySelectorAll('div[style]')) {
    const parent = node.parentElement;
    if (
      parent === box ||
      parent.tagName !== 'DIV' ||
      parent.hasAttribute('data-flow') ||
      node.style.width !== '60%' ||
      node.style.borderRadius !== '9px'
    )
      continue;
    const parts = Array.from(parent.children);
    if (
      parts.length % 2 === 1 &&
      Array.from(parent.childNodes).every((c) => c.nodeType === 1 || !c.textContent.trim()) &&
      parts.every((c, i) =>
        i % 2
          ? c.textContent.trim() === '↓'
          : c.style.width === '60%' &&
            c.style.textAlign === 'center' &&
            c.style.borderRadius === '9px',
      )
    )
      parent.dataset.flow = 'true';
  }
  for (const chart of box.querySelectorAll('div[data-flow="true"]')) prepareFlow(chart);
  return box.innerHTML;
}
edit.addEventListener('dblclick', (e) => {
  const chart = e.target.closest('div[data-flow="true"]');
  if (!chart) return;
  e.preventDefault();
  flowDialog(chart);
});
function revealCurrentNote() {
  if (standalone || $('sidebar').hidden) return;
  const row = $('list').querySelector(':scope > .active, :scope > .selected');
  if (!row || row.dataset.key !== id) return;
  const title = row.firstElementChild;
  const bounds = $('list').getBoundingClientRect();
  const rect = title.getBoundingClientRect();
  if (rect.top < bounds.top || rect.bottom > bounds.bottom)
    title.scrollIntoView({ block: 'center', inline: 'nearest' });
}
$('title').addEventListener('click', revealCurrentNote);
edit.addEventListener('click', revealCurrentNote);
edit.onclick = (e) => {
  if (e.target.closest('div[data-flow="true"]')) return;
  const link = e.target.closest('a');
  if (!link) return;
  e.preventDefault();
  if (link.dataset.attachment) {
    send('saveAttachment', { name: link.dataset.filename, data: link.dataset.attachment });
    return;
  }
  const key = link.dataset.note;
  if (key && live().includes(key)) {
    if (standalone) openNote(key);
    else {
      select(key);
      revealCurrentNote();
    }
  }
  else if (key) status.textContent = 'Linked note unavailable';
};
edit.onchange = (e) => {
  if (e.target.type === 'checkbox') {
    e.target.toggleAttribute('checked', e.target.checked);
    save();
  }
};
let replacingCode = false;
function save() {
  if (!ready || !id || replacingCode) return;

  notes[id] = {
    createdAt: notes[id].createdAt,
    title: $('title').value,
    tags: tagEditor.value(),
    text: edit.innerText.replaceAll(String.fromCharCode(8203), ''),
    html: edit.innerHTML,
    time: Date.now(),
  };
  showDates(notes[id]);
  status.textContent = 'Saving…';
  send('save', { notes: { [id]: notes[id] } });
  render();
}
window.noteChanges = (changes) => {
  if (!ready) return;
  const old = notes[id];
  Object.assign(notes, changes);
  if (!id) return showOverview();
  if (notes[id]?.deleted) {
    if (standalone) return;
    if (live().length) select(live()[0]);
    else add();
  } else if (changes[id] && old?.time !== notes[id].time) {
    const scroll = edit.scrollTop;
    select(id);
    edit.scrollTop = scroll;
  } else render();
};
window.receive = ({ error, data, op, request }) => {
  if (op === 'formatCode') return formatReply(request, data, error);
  if (op === 'preferences' || op === 'setPreferences') {
    prefs.receive(op, data, error);
    return;
  }
  if (['settings', 'configure', 'test', 'lambda'].includes(op)) {
    remoteReply(op, data, error);
    if (op !== 'lambda' || error) return;
  }
  if (op === 'search' && !error) {
    if (data.query === $('search').value.trim().toLowerCase())
      render(new Set(data.matches));
    return;
  }
  if (error) {
    if (ready) document.body.inert = false;
    status.textContent = error;
    return;
  }
  if (data) {
    if (standalone && (!data[standalone] || data[standalone].deleted)) {
      status.textContent = 'Note unavailable';
      return;
    }
    notes = data;
    ready = true;
    document.body.inert = false;
    if (!id) showOverview();
    else if (notes[id] && !notes[id].deleted) select(id);
    else if (live().length) select(live()[0]);
    else add();
    status.textContent =
      op === 'lambda'
        ? 'Synced with Lambda'
        : status.textContent === 'Syncing…'
          ? 'Merged with folder'
          : 'Local workspace';
  } else status.textContent = 'Saved locally';
};
function showSidebar(visible) {
  $('sidebar').hidden = !visible;
  window.dispatchEvent(new Event('resize'));
}
const noteFind = setupFind(edit);
showSidebar(!standalone);
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.isComposing ||
      document.querySelector('dialog[open]')) return;
  if (e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (id) noteFind.open();
    return;
  }
  if (standalone) return;
  if (e.key === '1') {
    e.preventDefault();
    if (!e.repeat) returnHome();
    return;
  }
  if (e.key === '\\' || e.code === 'Backslash') {
    e.preventDefault();
    if (!e.repeat) showSidebar($('sidebar').hidden);
    return;
  }
  if (e.key.toLowerCase() !== 'k') return;
  noteFind.close();
  e.preventDefault();
  if ($('sidebar').hidden) showSidebar(true);
  $('search').focus();
  $('search').select();
});
searchTags(existingTags, render);
for (const el of [edit, $('title')]) el.oninput = save;
const updateCodeBlock = codeBlocks(edit, save);
tableTools(edit, dialog);
edit.ondrop = (e) => e.preventDefault();
edit.onpaste = (e) => {
  if (!e.clipboardData) return;
  const image = Array.from(e.clipboardData.files).find((file) =>
    /^image\/(png|jpeg|gif|webp)$/.test(file.type),
  );
  if (image) {
    e.preventDefault();
    insertImage(image);
    return;
  }
  if (!e.clipboardData.types.some((t) => t === 'text/html' || t === 'text/plain')) return;

  e.preventDefault();
  const html = e.clipboardData.getData('text/html');
  if (html && !getSelection().anchorNode?.parentElement?.closest('pre,code'))
    document.execCommand('insertHTML', false, sanitize(html));
  else document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
};
function dialog(label, fields, action, button = 'Insert', kind = '') {
  modal.dataset.kind = kind;
  $('label').textContent = label;
  $('fields').innerHTML = fields;
  for (const field of $('fields').querySelectorAll('input,textarea')) {
    field.setAttribute('autocapitalize', 'off');
    field.setAttribute('autocorrect', 'off');
    field.spellcheck = false;
  }
  $('ok').disabled = false;
  $('ok').textContent = button;
  $('ok').onclick = () => {
    modal.close();
    action();
    $('fields').replaceChildren();
  };
  modal.showModal();
}
$('cancel').onclick = () => modal.close();
function confirmDelete(key) {
  dialog(
    'Delete “' + (notes[key].title || 'Untitled') + '”?',
    '',
    () => {
      if (!notes[key] || notes[key].deleted) return;
      const list = $('list');
      // Capture the visible order before removing anything, ignoring rows still fading out.
      const rows = Array.from(list.children).filter(row => !row.inert);
      const index = rows.findIndex(row => row.dataset.key === key);
      const neighbor = index >= 0 ? rows[index + 1] || rows[index - 1] : null;
      if (index >= 0) animateRemoval(list, rows[index], index);
      notes[key] = { deleted: true, time: Date.now() };
      send('save', { notes: { [key]: notes[key] } });
      if (standalone) return;
      if (!id) return showOverview();
      if (id !== key) return render();
      if (neighbor) {
        focusAfterDelete = neighbor.dataset.key;
        select(focusAfterDelete);
      } else if ($('search').value.trim()) {
        id = null;
        showOverview();
      } else add();
    },
    'Delete',
    'delete-note',
  );
}
const folderSync = () =>
  dialog(
    'Encrypted sync',
    '<p>Enter a local folder synced by your cloud provider. Wait for it to finish downloading first. The newest edit wins per note.</p><input id="folder" placeholder="/Users/…/Cloud/Notes"><input id="pass" type="password" placeholder="Vault passphrase (12+ characters)"><p>Local notes are stored in plaintext. A lost passphrase cannot be recovered.</p>',
    () => {
      status.textContent = 'Syncing…';
      document.body.inert = true;
      send('sync', { folder: $('folder').value, pass: $('pass').value });
    },
    'Merge & encrypt',
  );
const listStyle = $('listStyle');
let activeList = '';
function showList(type) {
  activeList = type;
  listStyle.options[0].text = type ? 'No list' : 'List';
  listStyle.value = type;
}
listStyle.addEventListener('pointerdown', syncSelection);
listStyle.onchange = () => {
  const type = listStyle.value || activeList;
  if (type) cmd(type === 'ol' ? 'insertOrderedList' : 'insertUnorderedList');
};
function syncSelection() {
  const s = getSelection();
  if (!s.rangeCount || !edit.contains(s.anchorNode) || !edit.contains(s.focusNode)) return;
  range = s.getRangeAt(0).cloneRange();
  const node = s.focusNode;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if ($('sizePopup').hidden) {
    const adjacent = node.nodeType === 1 && node.childNodes[s.focusOffset - 1];
    const atCaret =
      adjacent?.nodeType === 1 && adjacent.matches('font,span,strong,b,i,u,em')
        ? adjacent
        : element;
    showSize(Math.round(parseFloat(getComputedStyle(atCaret).fontSize) * 10) / 10);
  }
  showList(element.closest('ul,ol')?.localName ?? '');
  $('heading').value = element.closest('h1,h2,h3')?.localName ?? 'p';
}
document.addEventListener('selectionchange', syncSelection);
edit.addEventListener('input', syncSelection);
$('heading').addEventListener('pointerdown', syncSelection);
function cmd(c, v) {
  edit.focus();
  if (range && edit.contains(range.startContainer)) {
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(range);
  }
  document.execCommand(c, false, v);
  syncSelection();
  save();
}
for (const b of document.querySelectorAll('[data-c]')) b.onclick = () => cmd(b.dataset.c);
$('heading').onchange = (e) => cmd('formatBlock', e.target.value);
for (const [id, action] of [
  ['color', 'foreColor'],
  ['highlightColor', 'hiliteColor'],
]) {
  const input = $(id);
  input.onpointerdown = syncSelection;
  input.onchange = () => {
    input.parentElement.style.setProperty('--ink', input.value);
    cmd(action, input.value);
  };
}
const fontSize = $('size'),
  sizeButton = $('sizeButton'),
  sizePopup = $('sizePopup');
for (let px = 10; px <= 32; px++)
  $('editorSize').add(new Option(px + ' px', String(px), px === 17, px === 17));
function showSize(px) {
  fontSize.value = px;
  $('sizePreview').style.fontSize = px + 'px';
  $('sizeLabel').textContent = px + ' px';
  fontSize.setAttribute('aria-valuetext', px + ' pixels');
}
function closeSize() {
  sizePopup.hidden = true;
  sizeButton.setAttribute('aria-expanded', 'false');
}
sizeButton.onclick = () => {
  if (!sizePopup.hidden) {
    closeSize();
    return;
  }
  syncSelection();
  $('sizePreview').textContent = getSelection().toString().trim().slice(0, 18) || 'Aa';
  sizePopup.hidden = false;
  sizeButton.setAttribute('aria-expanded', 'true');
};
document.addEventListener('pointerdown', (e) => {
  if (!$('sizeControl').contains(e.target)) closeSize();
});
document.addEventListener('keydown', (e) => {
  if (sizePopup.hidden) return;
  if (e.key === 'Escape') {
    closeSize();
    edit.focus();
  } else if (e.target !== fontSize) closeSize();
});
fontSize.oninput = () => showSize(fontSize.value);
fontSize.onchange = () => {
  const px = fontSize.value;
  closeSize();
  const selection = getSelection();
  const saved = range?.cloneRange();
  edit.focus();
  if (saved && edit.contains(saved.commonAncestorContainer)) {
    selection.removeAllRanges();
    selection.addRange(saved);
  }
  if (!selection.rangeCount || !edit.contains(selection.anchorNode)) return;
  if (selection.isCollapsed) {
    // Keep a caret inside the new style until the next character is typed.
    document.execCommand('insertHTML', false, '<span style="font-size:' + px + 'px">\u200b</span>');
  } else {
    // Let WebKit split inline runs at selection boundaries, including across paragraphs.
    document.execCommand('fontSize', false, '7');
    const selected = selection.getRangeAt(0);
    for (const font of edit.querySelectorAll('font[size="7"]')) {
      if (!selected.intersectsNode(font)) continue;
      font.removeAttribute('size');
      font.style.fontSize = px + 'px';
    }
  }
  syncSelection();
  showSize(px);
  save();
};
const insert = (h) => cmd('insertHTML', h + '<p><br></p>');
const tableButton = $('table'), picker = $('tablePicker'), grid = $('tableGrid');
function insertTable(cols, rows) {
  const row = '<tr>' + '<td><br></td>'.repeat(cols) + '</tr>';
  insert('<table>' + row.repeat(rows) + '</table>');
}
function closePicker() {
  picker.hidden = true;
  tableButton.setAttribute('aria-expanded', 'false');
}
function previewTable(cols, rows) {
  $('tableSize').textContent = cols + ' × ' + rows;
  for (const cell of grid.children) {
    const selected = cell.dataset.col <= cols && cell.dataset.row <= rows;
    cell.classList.toggle('chosen', selected);
    cell.tabIndex = +cell.dataset.col === cols && +cell.dataset.row === rows ? 0 : -1;
  }
}
for (let row = 1; row <= 8; row++) {
  for (let col = 1; col <= 10; col++) {
    const cell = document.createElement('button');
    cell.dataset.col = col;
    cell.dataset.row = row;
    cell.setAttribute('aria-label', col + ' columns, ' + row + ' rows');
    cell.onpointerenter = cell.onfocus = () => previewTable(col, row);
    cell.onclick = () => {
      closePicker();
      insertTable(col, row);
    };
    grid.append(cell);
  }
}
tableButton.onclick = () => {
  if (!picker.hidden) return closePicker();
  syncSelection();
  picker.hidden = false;
  tableButton.setAttribute('aria-expanded', 'true');
  previewTable(1, 1);
  const rect = tableButton.getBoundingClientRect();
  picker.style.left = Math.max(8, Math.min(rect.left, innerWidth - picker.offsetWidth - 8)) + 'px';
  picker.style.top = Math.max(8, Math.min(rect.bottom + 6, innerHeight - picker.offsetHeight - 8)) + 'px';
  grid.firstElementChild.focus({preventScroll: true});
};
picker.onkeydown = (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    closePicker();
    edit.focus();
    return;
  }
  const delta = {ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1]}[e.key];
  if (!delta || !grid.contains(e.target)) return;
  e.preventDefault();
  const current = grid.querySelector('[tabindex="0"]').dataset;
  const col = +current.col + delta[0], row = +current.row + delta[1];
  grid.querySelector(`[data-col="${col}"][data-row="${row}"]`)?.focus();
};
document.addEventListener('pointerdown', (e) => {
  if (!picker.hidden && !picker.contains(e.target) && !tableButton.contains(e.target)) closePicker();
});
picker.onfocusout = (e) => {
  if (e.relatedTarget && !picker.contains(e.relatedTarget)) closePicker();
};
window.addEventListener('resize', closePicker);
$('customTable').onclick = () => {
  closePicker();
  dialog(
    'Insert table',
    'Rows<input id="rows" type="number" min="1" max="30" value="3">Columns<input id="cols" type="number" min="1" max="30" value="3">',
    () => {
      const num = (k) => Math.min(30, Math.max(1, +$(k).value));
      insertTable(num('cols'), num('rows'));
    },
  );
};
$('image').onclick = () => $('file').click();
$('file').onchange = (e) => {
  insertImage(e.target.files[0]);
  e.target.value = '';
};
function insertImage(file) {
  if (!file) return;
  const k = id,
    r = new FileReader();
  r.onload = () => {
    if (id === k && /^data:image\/(png|jpeg|gif|webp);base64,/.test(r.result))
      insert('<img src="' + r.result + '">');
  };
  r.readAsDataURL(file);
}
$('code').onclick = () => {
  const selection = getSelection();
  const node = selection.focusNode;
  const block = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('pre');
  const existing = block && edit.contains(block) ? block : null;
  dialog(
    existing ? 'Edit code block' : 'Highlighted code',
    `<div id="codeLanguage"><select id="lang" aria-label="Language"></select>
      <button type="button" id="formatCode" title="Format code (⇧⌥F)" aria-keyshortcuts="Shift+Alt+F">Format</button>
      <output id="codeDetection" aria-live="polite"></output></div>
      <div id="codeEditor">
        <pre id="codePreview" aria-hidden="true"></pre>
        <textarea id="source" aria-label="Code" placeholder="Paste code here" spellcheck="false" wrap="off"></textarea>
      </div>`,
    () => {
      const pre = document.createElement('pre');
      highlightCode(pre, resolveLanguage(), $('source').value);
      if (!existing) return insert(pre.outerHTML);
      if (!edit.contains(existing)) return;
      range = document.createRange();
      // Replacing the entire pre can merge its final line with the next paragraph.
      // Select just the old code as an atomic node. Blink also needs a temporary
      // sibling to keep the pre from being removed when its only child is replaced.
      if (existing.childNodes.length !== 1 || existing.firstChild?.nodeName !== 'CODE')
        highlightCode(existing, codeLanguage(existing), existing.innerText);
      const old = existing.firstElementChild;
      const guard = document.createElement('br');
      replacingCode = true;
      try {
        if (navigator.vendor !== 'Apple Computer, Inc.') existing.append(guard);
        old.contentEditable = 'false';
        range.selectNode(old);
        updateCodeBlock(() => cmd('insertHTML', pre.innerHTML));
      } finally {
        old.removeAttribute('contenteditable');
        guard.remove();
        replacingCode = false;
      }
      save();
    },
    existing ? 'Update' : 'Insert',
  );
  const resolveLanguage = setupCodeEditor(existing);
};
function flowDialog(chart) {
  clearImage();
  diagramDialog(chart, dialog, (box) => {
    if (!chart) insert(box.outerHTML);
    else if (edit.contains(chart)) {
      const previous = chart.querySelector('img');
      const image = box.querySelector('img');
      if (previous?.style.width) image.style.width = previous.style.width;
      if (previous?.hasAttribute('data-border')) image.setAttribute('data-border', '');
      if (chart.dataset.wrap) box.dataset.wrap = chart.dataset.wrap;
      chart.replaceWith(box);
      range = null;
      save();
      box.focus({ preventScroll: true });
    }
  });
}
$('flow').onclick = () => flowDialog();
edit.addEventListener('keydown', (e) => {
  if (e.target.matches('div[data-flow="true"]') && ['Enter', ' '].includes(e.key)) {
    e.preventDefault();
    flowDialog(e.target);
  }
});
document.body.inert = true;
const prefs = preferences(
  send,
  () => {
    if (ready) render();
  },
  () => sync(),
);
send('preferences');
send('load');

function escapeText(text) {
  const el = document.createElement('span');
  el.textContent = text;
  return el.innerHTML;
}
function textBlock(label, build) {
  dialog(label, '<input id="blockText" placeholder="Enter text" autofocus>', () =>
    insert(build(escapeText($('blockText').value) || '<br>')),
  );
}
function noteLink() {
  const keys = live().filter((k) => k !== id);
  if (!keys.length) {
    status.textContent = 'Create another note to link to';
    return;
  }
  dialog('Link to a note', '<select id="targetNote" aria-label="Note"></select>', () => {
    const key = $('targetNote').value;
    const a = document.createElement('a');
    a.dataset.note = key;
    a.href = '#';
    a.textContent = notes[key].title || 'Untitled';
    cmd('insertHTML', a.outerHTML + '&nbsp;');
  });
  for (const key of keys) $('targetNote').add(new Option(notes[key].title || 'Untitled', key));
}
const blocks = [
  [
    '☑',
    'Action item',
    () =>
      textBlock(
        'Action item',
        (t) => '<div class="task"><input type="checkbox" contenteditable="false"> ' + t + '</div>',
      ),
  ],
  ['i', 'Info panel', () => textBlock('Info panel', (t) => '<div class="panel">' + t + '</div>')],
  [
    '!',
    'Warning panel',
    () => textBlock('Warning panel', (t) => '<div class="panel warning">' + t + '</div>'),
  ],
  ['↗', 'Link to note', noteLink],
  ['▦', 'Table', () => $('table').click()],
  ['▧', 'Image', () => $('image').click()],
  ['<>', 'Code block', () => $('code').click()],
  ['↓', 'Mermaid diagram', () => $('flow').click()],
  ['“', 'Quote', () => textBlock('Quote', (t) => '<blockquote>' + t + '</blockquote>')],
  ['—', 'Divider', () => insert('<hr>')],
  ...[1, 2, 3].map((i) => ['H' + i, 'Heading ' + i, () => cmd('formatBlock', 'h' + i)]),
];
const menu = $('blocks'),
  search = $('findBlock'),
  choices = $('choices');
let current = 0;
function highlight() {
  Array.from(choices.children).forEach((el, i) => el.classList.toggle('current', i === current));
  choices.children[current]?.scrollIntoView({ block: 'nearest' });
}
search.oninput = () => {
  choices.replaceChildren();
  for (const [symbol, label, run] of blocks) {
    if (!label.toLowerCase().includes(search.value.toLowerCase())) continue;
    const button = document.createElement('button');
    const icon = document.createElement('span');
    icon.textContent = symbol;
    button.append(icon, label);
    button.onclick = () => {
      menu.hidden = true;
      run();
    };
    choices.append(button);
  }
  if (!choices.children.length) choices.textContent = 'No matching blocks';
  current = 0;
  highlight();
};
function showMenu(rect) {
  menu.hidden = false;
  search.value = '';
  search.oninput();
  menu.style.left = Math.max(0, Math.min(rect.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top =
    Math.max(0, Math.min(rect.bottom + 6, innerHeight - menu.offsetHeight - 8)) + 'px';
  search.focus();
}
$('plus').onclick = () => showMenu($('plus').getBoundingClientRect());
edit.onkeydown = (e) => {
  if (e.key === 'Backspace') return mergeSoftLines(edit, e);
  if (e.key === 'Enter' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
      !e.isComposing && !e.defaultPrevented && e.target === edit) {
    // Keep the break within the current paragraph and in the native undo history.
    if (document.execCommand('insertLineBreak')) e.preventDefault();
    return;
  }
  if (e.key !== '/' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
  const s = getSelection();
  if (!s.isCollapsed || !s.rangeCount || s.anchorNode.parentElement?.closest('pre,code')) return;
  if (s.anchorNode.nodeType === 3 && /\S$/.test(s.anchorNode.data.slice(0, s.anchorOffset))) return;
  e.preventDefault();
  range = s.getRangeAt(0).cloneRange();
  const rect = range.getBoundingClientRect();
  showMenu(rect.height ? rect : edit.getBoundingClientRect());
};
search.onkeydown = (e) => {
  const count = choices.children.length;
  if (e.key === 'Escape') {
    menu.hidden = true;
    edit.focus();
    if (range)
      getSelection().setBaseAndExtent(
        range.startContainer,
        range.startOffset,
        range.endContainer,
        range.endOffset,
      );
  }
  if (e.key === 'Enter') choices.children[current]?.click();
  if (count && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    current = (current + (e.key === 'ArrowDown' ? 1 : -1) + count) % count;
    highlight();
  }
};
document.addEventListener('pointerdown', (e) => {
  if (!menu.contains(e.target)) menu.hidden = true;
});

const remote = $('remote'),
  feedback = $('feedback'),
  controls = $('remoteFields');
const params = () => ({
  function: $('functionName').value.trim(),
  profile: $('profile').value.trim(),
  region: $('region').value.trim(),
  key: $('shared').value.trim(),
});
function request(op) {
  controls.disabled = true;
  feedback.className = '';
  feedback.textContent = {
    settings: 'Loading settings…',
    configure: 'Saving…',
    test: 'Testing connection…',
    lambda: 'Syncing notes…',
  }[op];
  send(op, op === 'settings' ? {} : params());
}
function sync() {
  remote.showModal();
  request('settings');
}
function remoteReply(op, data, error) {
  controls.disabled = false;
  feedback.className = error ? 'bad' : '';
  if (error) {
    feedback.textContent = error;
    return;
  }
  if (op === 'settings' || op === 'configure') {
    $('functionName').value = data.function || 'nevernote-sync';
    $('profile').value = data.profile || 'default';
    $('region').value = data.region || 'us-east-1';
    $('shared').value = '';
    $('shared').placeholder = data.function
      ? 'Saved in Keychain · leave blank to reuse'
      : '32 bytes, Base64 encoded';
    feedback.textContent =
      op === 'configure'
        ? 'Settings saved.'
        : 'Test before syncing. Sync now uses the fields above.';
  } else if (op === 'test') feedback.textContent = 'Connected. No notes transferred.';
  else remote.close();
}
remote.oncancel = (e) => {
  if (controls.disabled) e.preventDefault();
};
remote.onclose = () => {
  $('shared').value = '';
};
$('dismiss').onclick = () => remote.close();
$('probe').onclick = () => request('test');
$('storeConfig').onclick = () => request('configure');
$('runSync').onclick = () => request('lambda');
$('folderMode').onclick = () => {
  remote.close();
  folderSync();
};
