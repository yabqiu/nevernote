import { setupAttachments } from './attachments.js';
import { drawingDialog } from './drawing.js';
import { toast } from './feedback.js';
import { noteStats } from './note-stats.js';
import { setupNoteTitle } from "./note-title.js";
import { setupTextTools } from './text-tools.js';
import { setupSelectionTools } from './selection-tools.js';
import { setupToolbar } from './toolbar.js';
import { noteDate } from './note-dates.js';
import { setupImagePreview } from './image-preview.js';
import { setupSidebar } from './sidebar.js';
import { setupEditorMenus, presets } from './editor-menu.js';
import { setupExport } from './markdown-export.js';
import { checklist } from './checklist.js';
import { setupTrash } from './trash.js';
import { securityUI } from './security.js';
import { overview } from './overview.js';
import { mergeSoftLines } from './soft-breaks.js';
import { setupFind } from './find-note.js';
import { formatReply } from './format-code.js';
import { importMarkdown } from './markdown-import.js';
import { tableTools } from './tables.js';
import { exportDiagram, prepareFlow, diagramDialog, refreshDiagrams, editorHTML } from './mermaid-editor.js';
import { matchesTags, parseSearch, searchResult } from './search.js';
import { imageResize, imageCaret } from './images.js';
import { setupBackup } from './backup.js';
import { setupUpdates } from './updates.js';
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
const setTitle = setupNoteTitle($("title"), $("titleMeasure"), edit);
const updateStats = noteStats(edit, $('noteStats'));
const standalone = window.standaloneNote;
let notes = {},
  id = standalone,
  ready = false,
  range;
// Keep the bar mounted while focus moves between the editor and its controls.
const bar = $('bar');
setupToolbar(bar);
const editingSurface = '#edit, #bar, #selectionTools, #stylePanel, #blocks, #imageFrame, #tablePicker, #tableTools';
let pickingCaret = false, reading = false, scrollTimer;
let toolbarMode = 'auto', formattingBar = true;

function updateToolbar() {
  if (pickingCaret || (modal.open && !bar.hidden)) return;
  const editing = document.activeElement.closest(editingSurface);
  const hidden = !formattingBar || (toolbarMode !== 'always' && (!editing || reading));
  if (bar.hidden !== hidden) bar.hidden = hidden;
}
function applyToolbarMode() {
  const mode = $('toolbarMode').value;
  if (mode !== toolbarMode) {
    toolbarMode = mode;
    // View overrides the saved choice only in this window until the mode changes.
    formattingBar = mode !== 'selection';
    resumeEditing();
  }
}
function resumeEditing() {
  clearTimeout(scrollTimer);
  reading = false;
  updateToolbar();
}
function pauseEditing() {
  if (toolbarMode !== 'auto' || document.activeElement !== edit || pickingCaret ||
      !getSelection().isCollapsed || edit.classList.contains('paintFormat') ||
      document.querySelector('dialog[open],#stylePanel:not([hidden]),#blocks:not([hidden]),#moreTools[aria-expanded=true],#imageFrame:not([hidden])')) return;
  reading = true;
  updateToolbar();
}
document.addEventListener('pointerdown', e => {
  clearTimeout(scrollTimer);
  pickingCaret = bar.hidden && edit.contains(e.target);
  if (edit.contains(e.target)) reading = false;
  if (toolbarMode !== 'always' && !e.target.closest(editingSurface) && !modal.open) bar.hidden = true;
}, true);
function finishCaret() {
  if (!pickingCaret) return;
  pickingCaret = false;
  updateToolbar();
}
document.addEventListener('pointerup', finishCaret, true);
document.addEventListener('pointercancel', finishCaret, true);
document.addEventListener('focusin', e => {
  if (edit.contains(e.target)) resumeEditing();
  else updateToolbar();
});
document.addEventListener('focusout', () => requestAnimationFrame(updateToolbar));
modal.addEventListener('close', updateToolbar);
edit.addEventListener('beforeinput',resumeEditing);
edit.addEventListener('compositionstart',resumeEditing);
edit.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented && getSelection().isCollapsed &&
      $('tablePicker').hidden && $('tableTools').hidden) pauseEditing();
  else if (['PageUp','PageDown'].includes(e.key)) scheduleReading();
});
function scheduleReading() {
  clearTimeout(scrollTimer);
  if (toolbarMode === 'auto' && !bar.hidden && edit.scrollHeight > edit.clientHeight)
    scrollTimer = setTimeout(pauseEditing, 550);
}
// Explicit scrolling only. Typing near the bottom also scrolls the editor.
edit.addEventListener('wheel',scheduleReading,{passive:true});
document.addEventListener('selectionchange', () => {
  const selection = getSelection();
  if (reading && !selection.isCollapsed && edit.contains(selection.anchorNode)) resumeEditing();
});
// WebKit doesn't focus toolbar buttons on click. Preserve the editing selection.
bar.addEventListener('mousedown', (e) => {
  if (e.target.closest('button')) e.preventDefault();
});
let pendingSaves = 0, savingTimer, saveFailed = false;
const send = (op, extra = {}) => {
  if (op === 'save' && ++pendingSaves === 1) {
    // Fast local saves should not flash a message on every keystroke.
    savingTimer = setTimeout(() => {
      if (!status.textContent) status.textContent = 'Saving…';
    }, 250);
  }
  window.ipc.postMessage(JSON.stringify({ op, ...extra }));
};
const live = () =>
  Object.keys(notes)
    .filter((k) => !notes[k].deleted)
    .sort((a, b) => notes[b].time - notes[a].time);
const existingTags = () => live().map((k) => notes[k].tags);
window.searchByTag = tag => {
  if (standalone) return send('searchTag', { tag });
  noteFind.clearResult();
  $('search').value = tagQuery(tag);
  focusSearch();
  render();
};
const tagEditor = createTags(existingTags, save, window.searchByTag);
function openNote(key) {
  send('openNote', { id: key, title: notes[key].title || 'Untitled' });
}
const noteMenu = $('noteMenu');
let menuRow;
function closeNoteMenu() {
  menuRow?.querySelector('.noteMore').setAttribute('aria-expanded','false');
  menuRow?.classList.remove('menuTarget');
  menuRow = null;
  noteMenu.hidden = true;
}
$('list').addEventListener('click', event => {
  const button = event.target.closest('.noteMore');
  if (!button) return;
  const row = button.parentElement;
  if (row === menuRow) return closeNoteMenu();
  const rect = button.getBoundingClientRect();
  showNoteMenu(row, rect.left, rect.bottom + 4, rect.top);
});
function showNoteMenu(row, x, y, anchorTop) {
  closeNoteMenu();
  menuRow = row;
  row.querySelector('.noteMore').setAttribute('aria-expanded','true');
  row.classList.add('menuTarget');
  noteMenu.hidden = false;
  if (y + noteMenu.offsetHeight > innerHeight - 6)
    y = anchorTop - noteMenu.offsetHeight - 4;
  noteMenu.style.left = Math.max(6,Math.min(x,innerWidth-noteMenu.offsetWidth-6))+'px';
  noteMenu.style.top = Math.max(6,Math.min(y,innerHeight-noteMenu.offsetHeight-6))+'px';
  noteMenu.querySelector('button').focus({preventScroll:true});
}
noteMenu.onclick = event => {
  const action = event.target.closest('button')?.id;
  if (!action || !menuRow) return;
  const key = menuRow.dataset.key;
  closeNoteMenu();
  if (!notes[key] || notes[key].deleted) return;
  if (action === 'noteOpen') openNote(key);
  if (action === 'noteExport') window.openMarkdownExport(key);
  if (action === 'noteTrash') confirmDelete(key);
};
noteMenu.onkeydown = event => {
  const items = Array.from(noteMenu.querySelectorAll('button'));
  if (event.key === 'Escape') {
    event.preventDefault();
    menuRow?.querySelector('.noteMore')?.focus({preventScroll:true});
    closeNoteMenu();
  } else if (['ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    items[(items.indexOf(document.activeElement)+step+items.length)%items.length].focus();
  }
};
for (const type of ['pointerdown','focusin']) {
  document.addEventListener(type,event=>{
    if (menuRow && !noteMenu.contains(event.target) &&
        event.target.closest('.noteMore')?.parentElement !== menuRow) closeNoteMenu();
  },true);
}
$('list').addEventListener('scroll',closeNoteMenu);
window.addEventListener('resize',closeNoteMenu);
window.addEventListener('blur',closeNoteMenu);
const moreButton = document.createElement('button');
moreButton.className = 'noteMore';
moreButton.title = 'More actions';
moreButton.setAttribute('aria-label','More actions');
moreButton.setAttribute('aria-haspopup','menu');
moreButton.setAttribute('aria-controls','noteMenu');
moreButton.setAttribute('aria-expanded','false');
moreButton.innerHTML = '<svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true"><path d="M4 9h.01M9 9h.01M14 9h.01" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg>';
function bindNote(row, title, key) {
  row.append(moreButton.cloneNode(true));
  // Keep the first click's target mounted for WebKit's native dblclick.
  row.dataset.key = key;
  visibleRows.set(key, row);
  title.ondblclick = () => openNote(key);
}
function selectRow(key, button) {
  // WebKit can keep the editable selection alive across a sidebar click.
  button.focus({ preventScroll: true });
  getSelection().removeAllRanges();
  range = null;
  if (key !== id) select(key, false);
  noteFind.locate(parseSearch($('search').value.trim().toLowerCase())?.bodyPattern);
  const row = visibleRows.get(key);
  for (const active of $('list').querySelectorAll(':scope > .active, :scope > .selected')) {
    if (active !== row) active.classList.remove('active', 'selected');
  }
  row.classList.add(row.matches('.result') ? 'selected' : 'active');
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
const refreshTrash = setupTrash(() => notes, changes => {
  Object.assign(notes, changes);
  send('save', { notes: changes });
  if (id) render(); else showOverview();
}, key => {
  $('search').value = '';
  select(key);
  revealCurrentNote();
});
const visibleRows = new Map();

const titleOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
let searchRefresh;
function compareNotes(a, b, sort) {
  const recent = b.time - a.time;
  if (sort === 'recent') return recent;
  if (sort === 'title' || sort === 'titleDesc') {
    const order = titleOrder.compare(a.title || 'Untitled', b.title || 'Untitled');
    return (sort === 'title' ? order : -order) || recent;
  }
  const date = sort.startsWith('created') ? note => note.createdAt : listTimestamp;
  const x = date(a), y = date(b);
  if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : recent;
  if (!Number.isFinite(y)) return -1;
  return (sort.endsWith('Asc') ? x - y : y - x) || recent;
}
function updateSummary(btn, note) {
  const date = listTimestamp(note);
  const fields = [note.title || 'Untitled', note.text.slice(0, 90) || 'Empty note',
    noteDate(date)];
  fields.forEach((value, i) => {
    const el = btn.children[i];
    if (el.textContent !== value) el.textContent = value;
  });
}

// Editing a single note rarely changes the position of any other row.
function refreshEditedRow(key, previous) {
  if (standalone) return;
  const list = $('list');
  const query = $('search').value.trim().toLowerCase();
  const note = notes[key];
  const row = visibleRows.get(key);
  if (query && (query !== list.dataset.query || parseSearch(query)?.titlePattern ||
      previous.tags !== note.tags)) {
    // Recheck full-text matches after a typing burst. Writes are still immediate.
    clearTimeout(searchRefresh);
    searchRefresh = setTimeout(render, 180);
    return;
  }
  if (!row) return;
  updateSummary(row.firstElementChild, note);
  const sort = list.dataset.sort;
  const compare = other => compareNotes(note, notes[other.dataset.key], sort);
  const prev = row.previousElementSibling, next = row.nextElementSibling;
  if ((!prev || (!prev.inert && compare(prev) >= 0)) &&
      (!next || (!next.inert && compare(next) <= 0))) return;
  const before = Array.from(list.children).find(other =>
    other !== row && !other.inert && compare(other) < 0);
  list.insertBefore(row, before || null);
}
function render(matches) {
  clearTimeout(searchRefresh);
  if (standalone) return;
  refreshTrash();
  const q = $('search').value.trim().toLowerCase();
  const search = q ? parseSearch(q) : null;
  if (search?.titlePattern && !matches) {
    send('search', { query: q, words: search.words, titles: search.titles });
    return;
  }
  const sort = $('sortNotes').value;
  const keys = Object.keys(notes).filter(k => !notes[k].deleted &&
    (!q || (search && (!matches || matches.has(k)) && matchesTags(notes[k],search.tags))));
  keys.sort((a,b) => compareNotes(notes[a],notes[b],sort));
  closeNoteMenu();
  visibleRows.clear();
  const list = $('list');
  const scroll = list.dataset.query === q && list.dataset.sort === sort ? list.scrollTop : 0;
  list.dataset.sort = sort;
  list.dataset.query = q;
  list.replaceChildren();
  for (const k of keys) {
    const n = notes[k];
    if (search?.titlePattern) {
      const row = searchResult(n, search, event => selectRow(k, event.currentTarget), k === id);
      bindNote(row, row.querySelector('b').parentElement, k);
      list.append(row);
      continue;
    }
    const btn = document.createElement('button');
    btn.innerHTML = '<b></b><small></small><small></small>';
    updateSummary(btn, n);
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
    ? total + (total === 1 ? ' Result' : ' Results')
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
const { clearImage, selectedDrawing } = imageResize(edit, save, target =>
  target.matches('[data-flow]') ? flowDialog(target) : previewImage(target), dialog, chart => exportDiagram(chart, send));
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
    el.textContent = noteDate(value, true);
    el.title = date.toLocaleString('en-US');
  }
}
const noteHeader = status.parentElement;
function returnHome() {
  if (standalone || !ready) return;
  noteFind.close();
  clearImage();
  closePicker();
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
    window.searchByTag(label);
  });
  if (refreshList) render();
}
let noteFade;
let editBaseline;
function bodyHTML() {
  return editorHTML(edit).replaceAll('</code>\u200b', '</code>');
}
function rememberOriginal() {
  editBaseline = {
    id, note: notes[id], title: $('title').value, tags: tagEditor.value(), html: bodyHTML(),
  };
}
function select(k, refresh = true) {
  noteFind.clearResult();
  const switching = id && id !== k && !$('notePane').hidden;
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
  setTitle(n.title);
  tagEditor.reset(n.tags);
  $('blocks').hidden = true;
  // Older releases stored rendered HTML alongside optional Markdown.
  edit.innerHTML = sanitize(n.html || marked.parse(n.markdown || ''));
  rememberOriginal();
  refreshDiagrams();
  updateStats(n.text ?? edit.innerText, true);
  edit.scrollTop = 0;
  noteFade?.cancel();
  if (switching && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    noteFade = $('notePane').animate([{opacity:.65}, {opacity:1}], {duration:130, easing:'ease-out'});
  }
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
  for (const photo of box.querySelectorAll('span[data-photo]')) {
    if (photo.querySelector(':scope > img')) photo.contentEditable = 'false';
  }
  return box.innerHTML;
}
const previewImage = setupImagePreview();
edit.addEventListener('dblclick', (e) => {
  const chart = e.target.closest('div[data-flow="true"]');
  if (!chart && !e.target.matches('img')) return;
  e.preventDefault();
  if (chart) return flowDialog(chart);
  clearImage();
  if (e.target.dataset.drawing) return draw(e.target);
  previewImage(e.target);
});
function revealCurrentNote() {
  if (standalone || $('sidebar').inert) return;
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
    previewFile(link.dataset.filename, link.dataset.attachment);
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
  else if ((e.metaKey || e.ctrlKey) && /^https?:\/\//i.test(link.getAttribute('href'))) {
    send('openWebLink', { url: link.href });
  }
};
edit.onchange = (e) => {
  if (e.target.type === 'checkbox') {
    e.target.toggleAttribute('checked', e.target.checked);
    save();
  }
};
let replacingCode = false;
function save(event) {
  if (!ready || !id || replacingCode) return;

  const previous = notes[id];
  const titleOnly = event?.target === $('title') && typeof previous.html === 'string' &&
    typeof previous.text === 'string' && !previous.markdown;
  notes[id] = {
    createdAt: previous.createdAt,
    title: $('title').value,
    tags: tagEditor.value(),
    text: titleOnly ? previous.text : edit.innerText.replaceAll(String.fromCharCode(8203), ''),
    html: titleOnly ? previous.html : bodyHTML(),
    time: Date.now(),
  };
  // Compare the rendered version, then restore the exact stored record, including
  // imported metadata and the original modification time.
  const base = editBaseline;
  const next = notes[id];
  const reverted = base?.id === id && next.title === base.title && next.tags === base.tags &&
    (next.html === base.html || (titleOnly && next.html === base.note.html) ||
      (!base.html && next.html === '<br>'));
  if (reverted) {
    notes[id] = base.note;
    if (previous === base.note && event?.type === 'input') return;
  }
  if (!titleOnly) updateStats(notes[id].text ?? edit.innerText);
  showDates(notes[id]);
  send('save', { notes: { [id]: notes[id] }, reverted });
  refreshEditedRow(id, previous);
}
window.noteChanges = (changes) => {
  if (!ready) return;
  const keys = Object.keys(changes);
  const key = keys[0], previous = notes[key];
  const editOnly = keys.length === 1 && previous && !previous.deleted && !changes[key].deleted;
  Object.assign(notes, changes);
  if (!id) return showOverview();
  if (editOnly) refreshEditedRow(key,previous);
  if (notes[id]?.deleted) {
    if (standalone) return;
    if (live().length) select(live()[0]);
    else { id = null; showOverview(); }
  } else if (changes[id]) {
    const scroll = edit.scrollTop;
    select(id, !editOnly);
    edit.scrollTop = scroll;
  } else if (!editOnly) render();
};
const exportReply = setupExport(send, () => {
  const query = !standalone && $('search').value.trim().toLowerCase();
  const list = $('list');
  const results = !query ? null : list.dataset.query !== query ? [] :
    Array.from(list.children).filter(row => !row.inert).map(row => row.dataset.key);
  return {ready, id, notes, keys: live(), results};
});
const vaultUI = securityUI(send);
window.receive = ({ error, data, op, request, security, busy, generation }) => {
  if (op === 'imageResult') return $('imageUrl')?.finishDownload?.(request, data, error);
  if (op === 'prepareRestart') {
    const canRestart = !pendingSaves && !saveFailed && !replacingCode &&
      !document.querySelector('dialog[open]:not(#updatesDialog, #vaultDialog.unlock)');
    if (canRestart) $('restartNotice').showModal();
    send('updateReady', {generation, ready:canRestart});
    return;
  }
  if (op === 'updateAborted') {
    $('restartNotice').close();
    if ($('updatesDialog').open) updateResult(null, error);
    return;
  }
  if (op === 'save') {
    saveFailed = !!error;
    pendingSaves = Math.max(0, pendingSaves - 1);
    if (!pendingSaves) {
      clearTimeout(savingTimer);
      if (!error) status.textContent = '';
    }
  }
  if (op === 'updateResult') return updateResult(data, error);
  if (op === 'backupStatus') return backup.receive({data,error,busy});
  if (op === 'exportResult') return exportReply({data,error});
  if (op === 's3Done' && !error && id && notes[id] && !$('notePane').hidden) rememberOriginal();
  if (op === 's3Log' && !data.title) data.title = notes[data.id]?.title;
  if (op?.startsWith('vault') || op?.startsWith('s3')) return vaultUI(op, data, error, security);
  if (op === 'formatCode') return formatReply(request, data, error);
  if (op === 'preferences' || op === 'setPreferences') {
    prefs.receive(op, data, error);
    return;
  }
  if (op === 'search' && !error) {
    if (data.query === $('search').value.trim().toLowerCase())
      render(new Set(data.matches));
    return;
  }
  if (error) {
    if (op === 'load') vaultUI(op, data, error);
    if (ready) document.body.inert = false;
    if (ready && op !== 'load') {
      status.textContent = '';
      toast(error, true);
    } else status.textContent = error;
    return;
  }
  if (op === 'noteIndex') {
    // Never replace the open note or newer cross-window updates with summaries.
    for (const [key, summary] of Object.entries(data)) {
      if (!Object.hasOwn(notes, key)) notes[key] = { ...summary, summaryOnly: true };
    }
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
    if (standalone && op === 'load') {
      document.documentElement.classList.remove('openingNote');
      send('noteIndex');
    }
    status.textContent = '';
    if (op === 'load') vaultUI(op, data);
  }
};
const sidebar = setupSidebar(standalone, layout => prefs.saveSidebar(layout));
const showSidebar = sidebar.show;
function focusSearch() {
  noteFind.close();
  if ($('sidebar').inert) showSidebar(true);
  $('search').focus();
  $('search').select();
}
const noteFind = setupFind(edit);
$('search').addEventListener('input', noteFind.clearResult);
$('clearSearch').addEventListener('click', noteFind.clearResult);
let zoomPercent = 100;
sidebar.restore();
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing ||
      document.querySelector('dialog[open]')) return;
  if (id && !$('notePane').hidden && ['+', '=', '-', '0'].includes(e.key)) {
    e.preventDefault();
    const previous = zoomPercent;
    zoomPercent = e.key === '0' ? 100 : Math.min(200,Math.max(50,previous+(e.key === '-' ? -10 : 10)));
    const center = edit.scrollTop + edit.clientHeight / 2;
    edit.style.zoom = String(zoomPercent / 100);
    edit.scrollTop = center - edit.clientHeight / 2;
    toast('Zoom ' + zoomPercent + '%');
    return;
  }
  if (e.shiftKey) {
    if (!standalone && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      focusSearch();
    }
    return;
  }
  if (e.key.toLowerCase() === 'f') {
    e.preventDefault();
    if (id) noteFind.open();
    return;
  }
  if (e.key.toLowerCase() === 'k' && e.target === edit) {
    e.preventDefault();
    if (!e.repeat) editLink();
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
    if (!e.repeat) showSidebar($('sidebar').inert);
    return;
  }
});
searchTags(existingTags, render);
for (const el of [edit, $('title')]) el.oninput = save;
const updateCodeBlock = codeBlocks(edit, save, replaceCode);
tableTools(edit, dialog);
const previewFile = setupAttachments(edit, () => id, send, (target, html, endsWithImage) => {
  range = target;
  if (endsWithImage) return insert(html);
  cmd('insertHTML', html);
});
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
for (const cancelId of ['cancel','purgeCancel','cancelExport','linkCancel']) {
  const cancel = $(cancelId);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'dialogClose';
  close.textContent = '×';
  close.setAttribute('aria-label', 'Close dialog');
  close.onclick = () => cancel.click();
  cancel.closest('dialog').append(close);
}
function confirmDelete(key) {
  dialog(
    'Move “' + (notes[key].title || 'Untitled') + '” to Trash?',
    '<p>You can restore this note from Trash.</p>',
    () => {
      if (!notes[key] || notes[key].deleted) return;
      const list = $('list');
      // Capture the visible order before removing anything, ignoring rows still fading out.
      const rows = Array.from(list.children).filter(row => !row.inert);
      const index = rows.findIndex(row => row.dataset.key === key);
      const neighbor = index >= 0 ? rows[index + 1] || rows[index - 1] : null;
      if (index >= 0) animateRemoval(list, rows[index], index);
      const when = Math.max(Date.now(), notes[key].time + 1);
      notes[key] = { ...notes[key], deleted: true, trashedAt: when, time: when };
      send('save', { notes: { [key]: notes[key] } });
      if (standalone) return;
      if (!id) return showOverview();
      if (id !== key) return render();
      if (neighbor) {
        focusAfterDelete = neighbor.dataset.key;
        select(focusAfterDelete);
      } else { id = null; showOverview(); }
    },
    'Move to Trash',
    'delete-note',
  );
}
const folderSync = () =>
  dialog(
    'Encrypted sync',
    '<p>Enter a local folder synced by your cloud provider. Wait for it to finish downloading first. The newest edit wins per note.</p><input id="folder" placeholder="/Users/…/Cloud/Notes"><input id="pass" type="password" placeholder="Vault passphrase (12+ characters)"><p>Local notes are stored in plaintext. A lost passphrase cannot be recovered.</p>',
    () => {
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
  listStyle.querySelector('optgroup').disabled = !type;
  listStyle.value = type;
}
listStyle.addEventListener('pointerdown', syncSelection);
listStyle.onchange = () => {
  const type = listStyle.value || activeList;
  if (type === 'indent' || type === 'outdent') {
    listStyle.value = activeList;
    return cmd(type);
  }
  if (type) cmd(type === 'ol' ? 'insertOrderedList' : 'insertUnorderedList');
};
const formatButtons = [...bar.querySelectorAll('[data-c]')];
function syncSelection() {
  const s = getSelection();
  if (!s.rangeCount || !edit.contains(s.anchorNode) || !edit.contains(s.focusNode)) return;
  range = s.getRangeAt(0).cloneRange();
  const node = s.focusNode;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  $('inlineCode').disabled = !!element.closest('pre,[contenteditable=false]');
  $('inlineCode').setAttribute('aria-pressed', String(!!element.closest('code') && !$('inlineCode').disabled));
  $('webLink').setAttribute('aria-pressed', String(!!selectedLink(range)));
  const formats = selectionFormats(range);
  for (const button of formatButtons) {
    const command = button.dataset.c;
    const pressed = formats ? formats[command] : document.queryCommandState(command);
    button.setAttribute('aria-pressed', String(pressed));
  }
  if (document.activeElement !== fontSize) {
    const adjacent = node.nodeType === 1 && node.childNodes[s.focusOffset - 1];
    const atCaret =
      adjacent?.nodeType === 1 && adjacent.matches('font,span,strong,b,i,u,em')
        ? adjacent
        : element;
    showSize(formats?.px ?? Math.round(parseFloat(getComputedStyle(atCaret).fontSize) * 10) / 10);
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
  applyCommand(c, v);
}
function applyCommand(c, v) {
  document.execCommand(c, false, v);
  syncSelection();
  save();
}
const modifier = window.nevernoteWindows ? 'Ctrl' : '⌘';
const inlineKeys = { b: 'bold', i: 'italic', u: 'underline' };
for (const button of formatButtons) {
  const key = button.dataset.c === 'strikeThrough'
    ? 'Shift+X'
    : Object.keys(inlineKeys).find(k => inlineKeys[k] === button.dataset.c).toUpperCase();
  button.title = button.getAttribute('aria-label') + ' (' + modifier + '+' + key + ')';
  button.setAttribute('aria-keyshortcuts', (window.nevernoteWindows ? 'Control+' : 'Meta+') + key);
  button.onclick = () => cmd(button.dataset.c);
}
$('heading').title = 'Body / H1–H3 (' + modifier + (window.nevernoteWindows ? '+Alt' : '+Option') + '+0–3)';
listStyle.title = 'Numbered / bulleted list (' + modifier + '+Shift+7 / 8)';
edit.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing || e.target !== edit ||
      (window.nevernoteWindows ? !e.ctrlKey || e.metaKey : !e.metaKey || e.ctrlKey)) return;
  const selection = getSelection();
  if (!selection.rangeCount || !edit.contains(selection.anchorNode) ||
      !edit.contains(selection.focusNode)) return;
  let command, value;
  if (e.altKey) {
    if (e.shiftKey || e.getModifierState('AltGraph') || !/^Digit[0-3]$/.test(e.code)) return;
    command = 'formatBlock';
    value = ['p', 'h1', 'h2', 'h3'][Number(e.code.slice(-1))];
  } else if (e.shiftKey) {
    if (e.code === 'Backslash') command = 'removeFormat';
    else command = { Digit7: 'insertOrderedList', Digit8: 'insertUnorderedList', KeyX: 'strikeThrough' }[e.code];
  } else {
    command = inlineKeys[e.key.toLowerCase()];
  }
  if (!command) return;
  e.preventDefault();
  // Keep the live selection and pending typing styles intact between shortcuts.
  if (!e.repeat) applyCommand(command, value);
});
$('heading').onchange = (e) => cmd('formatBlock', e.target.value);
function toggleInlineCode() {
  const target = range?.cloneRange();
  if (!target || !edit.contains(target.commonAncestorContainer)) return;
  const node = target.commonAncestorContainer;
  const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  if (el.closest('pre,[contenteditable=false]')) return;
  const existing = el.closest('code');
  if (existing) {
    if (target.collapsed) target.selectNodeContents(existing);
    range = target;
    cmd('removeFormat');
    return;
  }
  function wrap(text) {
    if (!text) return;
    const code = document.createElement('code');
    code.textContent = text;
    range = target;
    cmd('insertHTML',code.outerHTML + '\u200b');
  }
  if (target.collapsed) {
    dialog('Inline code','<input id="inlineText" placeholder="Code" spellcheck="false">', () => wrap($('inlineText').value));
    $('inlineText').focus();
  } else if (!target.cloneContents().querySelector('p,div,pre,hr,table,br,li,img,input,a,svg,video,audio,[contenteditable=false]')) {
    wrap(target.toString());
  } else status.textContent = 'Select text within one line for inline code.';
}
const fontSize = $('size');
for (const px of presets) fontSize.add(new Option(px + ' px', String(px), px === 16, px === 16));
for (let px = 10; px <= 32; px++)
  $('editorSize').add(new Option(px + ' px', String(px), px === 16, px === 16));
function hasDecoration(element, line) {
  // Text decoration can come from an ancestor even when a child reports none.
  for (let el = element; el && el !== edit; el = el.parentElement) {
    if (getComputedStyle(el).textDecorationLine.includes(line)) return true;
  }
  return false;
}
function selectionFormats(selected) {
  // At a caret the browser also knows styles toggled before the next keystroke.
  if (selected.collapsed) return null;
  const root = selected.commonAncestorContainer;
  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let result;
  for (let text = root.nodeType === Node.TEXT_NODE ? root : nodes.nextNode(); text; text = nodes.nextNode()) {
    if (!selected.intersectsNode(text) || !text.length ||
        (text === selected.startContainer && selected.startOffset === text.length) ||
        (text === selected.endContainer && !selected.endOffset)) continue;
    const el = text.parentElement;
    const style = getComputedStyle(el);
    const px = Math.round(parseFloat(style.fontSize) * 10) / 10;
    result ??= { px, bold: true, italic: true, underline: true, strikeThrough: true };
    if (result.px !== px) result.px = '';
    result.bold &&= Number(style.fontWeight) >= 600;
    result.italic &&= style.fontStyle !== 'normal';
    result.underline &&= hasDecoration(el, 'underline');
    result.strikeThrough &&= hasDecoration(el, 'line-through');
    if (!result.px && !result.bold && !result.italic && !result.underline && !result.strikeThrough) break;
  }
  return result;
}
function showSize(px) {
  if (fontSize.value === String(px)) return;
  // Keep imported sizes and heading sizes visible without accumulating options.
  fontSize.querySelector('[data-custom]')?.remove();
  if (px === '') {
    fontSize.selectedIndex = -1;
    return;
  }
  if (!presets.includes(Number(px))) {
    const option = new Option(px + ' px', String(px));
    option.dataset.custom = '';
    fontSize.add(option, [...fontSize.options].find(item => Number(item.value) > Number(px)) ?? null);
  }
  fontSize.value = px;
}
let sizeRange;
fontSize.onpointerdown = () => {
  syncSelection();
  sizeRange = range?.cloneRange();
};
fontSize.onfocus = () => { sizeRange ??= range?.cloneRange(); };
fontSize.onblur = () => { sizeRange = null; };
fontSize.onchange = () => applySize(fontSize.value);
function applySize(px) {
  const selection = getSelection();
  const saved = sizeRange ?? range?.cloneRange();
  sizeRange = null;
  if (!saved || !edit.contains(saved.commonAncestorContainer)) return;
  edit.focus();
  selection.removeAllRanges();
  selection.addRange(saved);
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
}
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
let imageRequest = 0;
$('image').onclick = () => {
  const note = id;
  const target = range?.cloneRange();
  dialog('Insert image', `
    <label>Image URL<input id="imageUrl" type="url" placeholder="https://example.com/image.png" autofocus></label>
    <label>Or choose a file<input id="menuImage" type="file" accept="image/png,image/jpeg,image/webp,image/gif"></label>
    <div id="imageMessage" role="status">Linked images are downloaded and saved in this note (up to 20 MB).</div>`,
    () => insertImage($('menuImage').files[0]), 'Insert', 'image');
  const url = $('imageUrl'), file = $('menuImage'), ok = $('ok'), message = $('imageMessage');
  const hint = message.textContent;
  const local = ok.onclick;
  ok.disabled = true;
  file.onchange = () => {
    url.value = '';
    message.textContent = hint;
    ok.disabled = !file.files.length;
  };
  url.oninput = () => {
    file.value = '';
    message.textContent = hint;
    ok.disabled = !url.value.trim();
  };
  url.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      ok.click();
    }
  };
  ok.onclick = () => {
    if (note !== id) return modal.close();
    if (file.files.length) {
      range = target;
      return local();
    }
    let address;
    try { address = new URL(url.value.trim()); } catch {}
    if (address?.protocol !== 'https:' || address.username || address.password) {
      message.textContent = 'Enter a direct HTTPS image URL without credentials.';
      return;
    }
    ok.disabled = file.disabled = url.disabled = true;
    message.textContent = 'Downloading image…';
    const token = ++imageRequest;
    url.finishDownload = (request, data, error) => {
      if (request !== token || !modal.open || note !== id) return;
      if (error) {
        ok.disabled = file.disabled = url.disabled = false;
        message.textContent = error;
        url.focus();
        return;
      }
      modal.close();
      $('fields').replaceChildren();
      range = target;
      insert('<img src="' + data + '">');
      toast('Image added');
    };
    send('downloadImage', {url:address.href, request:token});
  };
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
function replaceCode(existing, language, source, limit = existing?.dataset.codeLimit) {
  const pre = document.createElement('pre');
  highlightCode(pre, language, source);
  if (limit) pre.dataset.codeLimit = limit;
  if (!existing) return insert(pre.outerHTML);
  if (!edit.contains(existing)) return;
  range = document.createRange();
  if (limit) existing.dataset.codeLimit = limit;
  else delete existing.dataset.codeLimit;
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
      <output id="codeDetection" aria-live="polite"></output>
      <label id="blockLimitLabel">Max lines (0 = all)
        <input id="blockLimit" type="number" min="0" step="1" title="Leave blank to follow Settings">
      </label></div>
      <div id="codeEditor">
        <pre id="codePreview" aria-hidden="true"></pre>
        <textarea id="source" aria-label="Code" placeholder="Paste code here" spellcheck="false" wrap="off"></textarea>
      </div>`,
    () => replaceCode(existing, resolveLanguage(), $('source').value, limit.value),
    existing ? 'Update' : 'Insert',
  );
  const limit = $('blockLimit');
  limit.placeholder = 'Default · ' + (+$('codeLimit').value || 'All');
  limit.value = existing?.dataset.codeLimit || '';
  const resolveLanguage = setupCodeEditor(existing);
  const submit = $('ok').onclick;
  $('ok').onclick = () => { if (limit.reportValidity()) submit(); };
};
function draw(image) {
  clearImage();
  const insertion = range?.cloneRange();
  const note = id;
  drawingDialog(image, dialog, img => {
    if (note !== id) return;
    if (!image) {
      range = insertion;
      if (!range || !edit.contains(range.commonAncestorContainer)) {
        range = document.createRange();
        range.selectNodeContents(edit);
        range.collapse(false);
      }
      insert(img.outerHTML);
      if (!edit.hasChildNodes()) {
        edit.replaceChildren(img, document.createElement('p'));
        save();
      }
    }
    else if (edit.contains(image)) save();
  });
}
$('drawing').onclick = () => draw(selectedDrawing());
function flowDialog(chart) {
  clearImage();
  diagramDialog(chart, dialog, (box) => {
    if (!chart) insert(box.outerHTML);
    else if (edit.contains(chart)) {
      const previous = chart.querySelector('img');
      const image = box.querySelector('img');
      if (previous?.style.width) image.style.width = previous.style.width;
      for (const attr of ['data-border','data-rounded','data-shadow'])
        if (previous?.hasAttribute(attr)) image.setAttribute(attr, '');
      if (chart.dataset.wrap) box.dataset.wrap = chart.dataset.wrap;
      chart.replaceWith(box);
      range = null;
      save();
      box.focus({ preventScroll: true });
    }
  }, prefs, send);
}
$('flow').onclick = () => flowDialog();
edit.addEventListener('keydown', (e) => {
  if (e.target.matches('div[data-flow="true"]') && ['Enter', ' '].includes(e.key)) {
    e.preventDefault();
    flowDialog(e.target);
  }
});
document.body.inert = true;
const backup = setupBackup(send);
const updateResult = setupUpdates(send);
const prefs = preferences(
  send,
  () => {
    applyToolbarMode();
    if (id && notes[id]) updateStats(notes[id].text ?? edit.innerText, true);
    if (ready) render();
  },
  folderSync,
  sidebar.restore,
);
const showPalette = setupTextTools({edit,prefs,cmd,applySize,insert,syncSelection,getRange:() => range,inlineCode:toggleInlineCode});
$('searchHint').textContent = window.nevernoteWindows ? 'Ctrl+Shift+F' : '⇧⌘F';
$('search').title = 'Search notes (' + $('searchHint').textContent + ')';
if (window.nevernoteWindows) {
  $('winActions').hidden = false;
  $('winSettings').onclick = () => window.openSettings();
  const fileAction = action => {
    if (action === 'backup') window.openBackup();
    else if (action === 'updates') window.checkForUpdates();
    else if (action === 'new') window.createNote();
    else if (action === 'export') window.openMarkdownExport();
    else if (action === 'import') window.openMarkdownImport();
    else if (action) send('fileMenu', { action });
  };
  $('winFile').onchange = e => {
    const action = e.target.value;
    e.target.value = '';
    fileAction(action);
  };
  $('newNote').title = 'New note (Ctrl+N)';
  $('newNote').setAttribute('aria-keyshortcuts', 'Control+n');
  $('count').title = 'Notes overview (Ctrl+1)';
  $('emptyOverview').textContent = $('emptyOverview').textContent.replace('⌘N', 'Ctrl+N');
  document.addEventListener('keydown', e => {
    if (e.altKey || e.isComposing || document.querySelector('dialog[open]')) return;
    if (e.key === 'F11' && !e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) editorCommand('fullscreen');
      return;
    }
    if (!e.ctrlKey) return;
    const action = (e.shiftKey ? {i:'import',e:'export'} : {n:'new',o:'open'})[e.key.toLowerCase()];
    if (!action) return;
    e.preventDefault();
    if (!e.repeat) fileAction(action);
  });
}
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
function selectedLink(selected) {
  const node = selected.commonAncestorContainer;
  const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  const link = el.closest('a') || (selected.endOffset === selected.startOffset + 1 &&
    node.childNodes[selected.startOffset]?.closest?.('a'));
  return link && !link.matches('[data-note],[data-attachment]') ? link : null;
}
const webLink = $('webLink');
webLink.title = 'Insert or edit link (' + modifier + '+K)';
webLink.setAttribute('aria-keyshortcuts', window.nevernoteWindows ? 'Control+K' : 'Meta+K');
webLink.onclick = editLink;
setupSelectionTools({edit,bar,showPalette});
function editLink() {
  syncSelection();
  if (!range || !edit.contains(range.commonAncestorContainer)) return;
  const original = range.cloneRange();
  const link = selectedLink(original);
  const target = original.cloneRange();
  if (link) target.selectNodeContents(link);
  const container = target.commonAncestorContainer;
  const root = container.nodeType === Node.TEXT_NODE ? container.parentElement : container;
  if (root.closest('a[data-attachment],a[data-note],pre,[contenteditable=false]') ||
      target.cloneContents().querySelector('a[data-attachment],a[data-note],img,pre,[contenteditable=false]')) {
    status.textContent = 'Select editable text to add a link.';
    return;
  }
  const panel = $('linkDialog'), url = $('linkUrl'), text = $('linkText');
  const initial = target.toString();
  text.value = initial;
  url.value = link?.getAttribute('href') || (/^https?:\/\/\S+$/i.test(initial) ? initial : '');
  url.setCustomValidity('');
  url.oninput = () => url.setCustomValidity('');
  $('linkHeading').textContent = link ? 'Edit link' : 'Insert link';
  $('linkApply').textContent = link ? 'Apply' : 'Insert';
  $('unlink').hidden = !link;
  function finish(action, href) {
    panel.close();
    if (!edit.contains(original.commonAncestorContainer) || (link && !edit.contains(link))) return;
    range = original;
    if (!action) {
      edit.focus();
      getSelection().removeAllRanges();
      getSelection().addRange(original);
      return;
    }
    range = target;
    if (action === 'unlink') cmd('unlink');
    else if (initial && text.value === initial) cmd('createLink', href);
    else {
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.textContent = text.value || href;
      if (link) range.selectNode(link);
      cmd('insertHTML', anchor.outerHTML);
    }
  }
  panel.oncancel = e => { e.preventDefault(); finish(); };
  $('linkCancel').onclick = () => finish();
  $('unlink').onclick = () => finish('unlink');
  $('linkForm').onsubmit = e => {
    e.preventDefault();
    let value = url.value.trim();
    if (value && !/^[a-z][a-z0-9+.-]*:/i.test(value)) value = 'https://' + value;
    let parsed;
    try { parsed = new URL(value); } catch {}
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
      url.setCustomValidity('Enter an HTTP or HTTPS URL.');
      url.reportValidity();
      return;
    }
    finish('apply', parsed.href);
  };
  panel.showModal();
  url.focus();
  url.select();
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
const insertCheckbox = checklist(edit, () => range, save);
$('checkboxTool').onclick = insertCheckbox;
const blocks = [
  ['☐', 'Checkbox', insertCheckbox, 'todo task check checklist'],
  ['¶', 'Body', () => cmd('formatBlock','p'), 'paragraph text'],
  ['•', 'Bullet list', () => cmd('insertUnorderedList'), 'unordered ul'],
  ['1.', 'Numbered list', () => cmd('insertOrderedList'), 'ordered ol'],
  ['i', 'Info panel', () => textBlock('Info panel', (t) => '<div class="panel">' + t + '</div>')],
  [
    '!',
    'Warning panel',
    () => textBlock('Warning panel', (t) => '<div class="panel warning">' + t + '</div>'),
  ],
  ['↗', 'Link to note', noteLink],
  ['▦', 'Table', () => $('table').click()],
  ['▧', 'Image', () => $('image').click(), 'picture photo'],
  ['‹›', 'Inline code', toggleInlineCode],
  ['<>', 'Code block', () => $('code').click()],
  ['✎', 'Drawing', () => draw(), 'excalidraw sketch'],
  ['↓', 'Mermaid diagram', () => $('flow').click(), 'flowchart'],
  ['“', 'Quote', () => textBlock('Quote', (t) => '<blockquote>' + t + '</blockquote>')],
  ['—', 'Divider', () => insert('<hr>')],
  ...[1, 2, 3].map((i) => ['H' + i, 'Heading ' + i, () => cmd('formatBlock', 'h' + i)]),
];
const menu = $('blocks'),
  search = $('findBlock'),
  choices = $('choices');
let current = 0;
let slashRange = null;
function highlight() {
  Array.from(choices.children).forEach((el, i) => el.classList.toggle('current', i === current));
  choices.children[current]?.scrollIntoView({ block: 'nearest' });
}
search.oninput = () => {
  choices.replaceChildren();
  const query = search.value.trim().replace(/^\//,'').toLowerCase();
  const matches = blocks.map(block => {
    const [symbol, label, , aliases = ''] = block;
    const terms = [symbol, label, ...aliases.split(' ')].map(s => s.toLowerCase());
    return {block, exact: query && terms.includes(query), match: terms.some(s => s.includes(query))};
  }).filter(item => item.match);
  if (query) matches.sort((a,b) => Number(b.exact) - Number(a.exact));
  for (const {block:[symbol,label,run]} of matches) {
    const button = document.createElement('button');
    const icon = document.createElement('span');
    icon.textContent = symbol;
    button.append(icon, label);
    button.onmousedown = e => e.preventDefault();
    button.onclick = () => {
      menu.hidden = true;
      if (slashRange) {
        const token = slashRange;
        slashRange = null;
        if (!edit.contains(token.startContainer) || token.toString() !== '/' + search.value) return;
        range = token;
        cmd('delete');
      }
      run();
    };
    choices.append(button);
  }
  if (!choices.children.length) choices.textContent = 'No matching blocks';
  current = 0;
  highlight();
};
function showMenu(rect, token = null) {
  slashRange = token;
  search.hidden = !!token;
  search.value = token ? token.toString().slice(1) : '';
  search.oninput();
  menu.hidden = !!token && !choices.children.length;
  if (menu.hidden) return;
  menu.style.left = Math.max(0, Math.min(rect.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top =
    Math.max(0, Math.min(rect.bottom + 6, innerHeight - menu.offsetHeight - 8)) + 'px';
  if (!token) search.focus();
}
$('plus').onclick = () => showMenu($('plus').getBoundingClientRect());
edit.onkeydown = (e) => {
  if (e.key === 'Tab' && !e.defaultPrevented && !e.isComposing && e.target === edit &&
      !e.metaKey && !e.ctrlKey && !e.altKey && $('blocks').hidden) {
    const selection = getSelection();
    const item = node => {
      const el = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
      if (!edit.contains(el) || el.closest('pre,td,th,[contenteditable=false]')) return null;
      return el.closest('li');
    };
    const first = item(selection.anchorNode);
    const last = item(selection.focusNode);
    if (first && last && first.parentElement === last.parentElement) {
      e.preventDefault();
      applyCommand(e.shiftKey ? 'outdent' : 'indent');
      return;
    }
  }
  if (e.key === 'Backspace') return mergeSoftLines(edit, e);
  if (e.key === 'Enter' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
      !e.isComposing && !e.defaultPrevented && e.target === edit) {
    // Keep the break within the current paragraph and in the native undo history.
    if (document.execCommand('insertLineBreak')) e.preventDefault();
    return;
  }
};

// Keep literal text in the editor until a command is explicitly chosen.
edit.addEventListener('input', e => {
  const continuing = slashRange && !menu.hidden;
  if (!continuing && e.data !== '/') return;
  menu.hidden = true;
  const s = getSelection();
  const node = s.anchorNode;
  if (e.isComposing || !s.isCollapsed || node?.nodeType !== Node.TEXT_NODE ||
      !edit.contains(node) || node.parentElement.closest('pre,code,[contenteditable=false]')) return;
  const match = node.data.slice(0, s.anchorOffset).match(/(?:^|\s)(\/[a-z0-9]*)$/i);
  if (!match) return;
  const token = s.getRangeAt(0).cloneRange();
  token.setStart(node, s.anchorOffset - match[1].length);
  showMenu(token.getBoundingClientRect(), token);
});
edit.addEventListener('keydown', e => {
  if (menu.hidden || !slashRange || e.isComposing) return;
  if (e.key === 'Escape') {
    menu.hidden = true;
    e.preventDefault();
  } else if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
    navigateChoices(e);
  } else if (e.key === 'Enter' && !e.shiftKey && (search.value || current)) {
    e.preventDefault();
    choices.children[current].click();
  } else if (e.key === 'Enter' || e.key === 'Tab' || e.metaKey || e.ctrlKey ||
      ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
    menu.hidden = true;
  } else return;
  if (e.defaultPrevented) e.stopImmediatePropagation();
}, true);
edit.addEventListener('blur', () => {
  if (slashRange) menu.hidden = true;
});
search.onkeydown = (e) => {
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
  if (e.isComposing) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    if (choices.children.length) choices.children[current].click();
    else {
      menu.hidden = true;
      cmd('insertText','/' + search.value);
    }
  }
  navigateChoices(e);
};
function navigateChoices(e) {
  const count = choices.children.length;
  if (count && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    current = (current + (e.key === 'ArrowDown' ? 1 : -1) + count) % count;
    highlight();
  }
};
document.addEventListener('pointerdown', (e) => {
  if (!menu.contains(e.target)) menu.hidden = true;
});

function menuState() {
  const available = ready && !document.body.inert && !document.querySelector('dialog[open]');
  const note = available && !!id && !$('notePane').hidden;
  const editing = note && !!document.activeElement.closest(editingSurface + ', #winFormat, #winInsert, #winView')
    && !!range && edit.contains(range.commonAncestorContainer);
  const checked = [];
  if (!$('sidebar').inert) checked.push('sidebar');
  if (formattingBar) checked.push('toolbar');
  if (editing) {
    for (const button of formatButtons) {
      if (button.getAttribute('aria-pressed') === 'true') checked.push(button.dataset.c);
    }
    if (webLink.getAttribute('aria-pressed') === 'true') checked.push('webLink');
    checked.push($('heading').value, 'size' + fontSize.value);
    if (activeList) checked.push(activeList);
  }
  const unlocking = $('vaultDialog').matches('.unlock[open]');
  const help = available || (unlocking && !document.querySelector('dialog[open]:not(#vaultDialog)'));
  return {unlocking, help, ready:available, main:available && !standalone, note, editing, checked};
}

function editorCommand(key) {
  const state = menuState();
  if (key === 'documentation' && state.help) {
    const guide = $('documentation');
    if (state.unlocking) {
      const field = $('oldRow').hidden ? $('vaultKey') : $('vaultOld');
      guide.addEventListener('close', () => {
        if ($('vaultDialog').open) field.focus();
      }, {once:true});
    }
    guide.showModal();
    guide.querySelector('[aria-selected="true"]').focus();
    return;
  }
  if (!state.ready) return;
  if (key === 'fullscreen') return send('toggleFullscreen');
  if (key === 'toolbar') {
    formattingBar = !formattingBar;
    if (state.editing) edit.focus();
    resumeEditing();
    return;
  }
  if (key === 'find' && state.note) return noteFind.open();
  if (state.main) {
    if (key === 'overview') return returnHome();
    if (key === 'search') return focusSearch();
    if (key === 'sidebar') return showSidebar($('sidebar').inert);
  }
  if (!state.editing) return;
  if (document.activeElement !== edit) {
    const saved = range.cloneRange();
    edit.focus();
    getSelection().removeAllRanges();
    getSelection().addRange(saved);
  }
  if (formatButtons.some(b => b.dataset.c === key)) return applyCommand(key);
  if (['p','h1','h2','h3'].includes(key)) return applyCommand('formatBlock', key);
  if (key.startsWith('size') && presets.includes(Number(key.slice(4)))) return applySize(key.slice(4));
  if (key === 'inlineCode') return toggleInlineCode();
  if (['justifyLeft','justifyCenter','justifyRight','outdent','indent','superscript','subscript'].includes(key)) return applyCommand(key);
  if (key === 'quote') return applyCommand('formatBlock','blockquote');
  if (key === 'clear') return applyCommand('removeFormat');
  if (key === 'ul' || key === 'ol') return applyCommand(key === 'ul' ? 'insertUnorderedList' : 'insertOrderedList');
  if (key === 'noteLink') return noteLink();
  if (key === 'divider') return insert('<hr>');
  if (key === 'table') return $('customTable').click();
  // A native menu callback has no browser user gesture for file/color pickers.
  if (key === 'image') return $('image').click();
  if (key === 'color' || key === 'highlightColor') {
    $(key === 'color' ? 'textInk' : 'backInk').click();
    return;
  }
  if (['webLink','checkboxTool','code','flow','drawing'].includes(key)) $(key).click();
}
const refreshMenu = setupEditorMenus(send, menuState, key => {
  editorCommand(key);
  refreshMenu();
});
