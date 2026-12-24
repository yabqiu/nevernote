import clean from 'dompurify';
import { marked } from 'marked';
import Turndown from 'turndown';
import { splitTags } from './tags.js';
import { codeLanguage, copyText } from './code-blocks.js';

const $ = (id) => document.getElementById(id);
const cleanName = (name) =>
  Array.from(
    name
      .normalize('NFC')
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '-')
      .trim(),
  )
    .slice(0, 55)
    .join('')
    .replace(/^[. ]+|[. ]+$/g, '') || 'Untitled';
const iso = (ms) =>
  Number.isFinite(ms) && Number.isFinite(new Date(ms).getTime())
    ? new Date(ms).toISOString()
    : null;
const block = (s) => '\n\n' + s + '\n\n';
const fence = (lang, code) => {
  const ticks = String.fromCharCode(96);
  const lines = code.match(new RegExp(ticks + '+', 'g')) || [];
  const marker = ticks.repeat(lines.reduce((n, s) => Math.max(n, s.length + 1), 3));
  return block(
    marker +
      lang.replace(/[^\w.+#-]/g, '') +
      '\n' +
      code +
      (code.endsWith('\n') ? '' : '\n') +
      marker,
  );
};

export function exportNote(note, file, names, clipboard = false) {
  const format = file.split('.').pop();
  const assets = [];
  const head = {
    title: note.title || 'Untitled',
    created: iso(note.createdAt),
    modified: note.modifiedAt === null ? null : iso(note.time),
    tags: splitTags(note.tags || ''),
  };
  const front =
    '---\n' +
    Object.entries(head)
      .map(([k, v]) => k + ': ' + JSON.stringify(v))
      .join('\n') +
    '\n---\n\n';
  if (!note.html && format === 'md')
    return { file, markdown: front + (note.markdown || note.text || '') + '\n', assets };
  // Inert templates keep external images and embedded content from loading during export.
  const template = document.createElement('template');
  if (note.html || note.markdown) template.innerHTML = note.html || marked.parse(note.markdown);
  else template.content.append(document.createTextNode(note.text || ''));
  const root = document.createElement('div');
  root.append(template.content);
  root.querySelectorAll('script,style,iframe,button,object,embed').forEach((n) => n.remove());
  if (format === 'md')
    for (const img of root.querySelectorAll('div[data-flow] .mermaidSource')) {
      const pre = document.createElement('pre');
      pre.dataset.language = 'mermaid';
      pre.textContent = img.textContent;
      img.closest('div[data-flow]').replaceWith(pre);
    }
  for (const item of root.querySelectorAll('img, a[data-attachment]')) {
    const data = item.dataset.attachment || item.getAttribute('src') || '';
    if (!data.startsWith('data:')) continue;
    if (clipboard) {
      if (item.tagName === 'A') item.replaceWith(item.dataset.filename || item.textContent || 'Attachment');
      continue;
    }
    if (format !== 'md' && item.tagName === 'IMG') continue;
    const match = /^data:([^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/i.exec(data);
    if (!match) throw Error('Unsupported inline file in ' + file);
    const ext = match[1].split('/')[1]?.split('+')[0] || 'bin';
    const original = item.dataset.filename || 'image.' + ext;
    const suffix = original.match(/\.[a-z0-9]{1,12}$/i)?.[0] || '';
    const name =
      assets.length +
      1 +
      '-' +
      cleanName(original.slice(0, original.length - suffix.length)) +
      suffix;
    assets.push({ name, bytes: match[2] });
    const path =
      encodeURIComponent(file.slice(0, file.lastIndexOf('.')) + '.assets') +
      '/' +
      encodeURIComponent(name);
    item.removeAttribute('data-attachment');
    if (format === 'pdf') {
      // Relative links in printed PDFs would point at the temporary browser profile.
      item.replaceWith(item.textContent + ' (' + decodeURIComponent(path) + ')');
    } else item.setAttribute(item.tagName === 'IMG' ? 'src' : 'href', path);
  }
  for (const a of root.querySelectorAll('a[data-note]')) {
    const target = names.get(a.dataset.note);
    if (target && format === 'pdf') a.replaceWith(a.textContent + ' (' + target + ')');
    else if (target) a.setAttribute('href', encodeURIComponent(target));
    else a.replaceWith(a.textContent);
  }
  if (format !== 'md') return { file, html: richDocument(root, head), assets };
  const md = new Turndown({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' });
  md.addRule('photoCaption', {
    filter: n => n.matches('[data-photo] > [data-caption]'),
    replacement: text => block('*' + text + '*'),
  });
  md.addRule('codeBlock', {
    filter: 'pre',
    replacement: (_, n) => fence(codeLanguage(n), n.textContent),
  });
  md.addRule('strike', { filter: ['del', 's', 'strike'], replacement: (s) => '~~' + s + '~~' });
  md.addRule('task', {
    filter: (n) => n.classList.contains('task') && n.querySelector('input[type=checkbox]'),
    replacement: (s, n) =>
      '\n- [' + (n.querySelector('input').checked ? 'x' : ' ') + '] ' + s.trim() + '\n',
  });
  md.addRule('check', {
    filter: (n) => n.matches('input[type=checkbox]') && !n.closest('.task'),
    replacement: (_, n) => (n.closest('li') ? '' : '- ') + '[' + (n.checked ? 'x' : ' ') + '] ',
  });
  md.addRule('table', {
    filter: 'table',
    replacement: (_, table) => {
      const rows = [...table.rows];
      const width = Math.max(0, ...rows.map((r) => r.cells.length));
      if (!width) return '';
      const header = rows[0].querySelector('th') ? rows.shift() : null;
      const line = (cells) => '| ' + cells.join(' | ') + ' |';
      const row = (r) =>
        line(
          Array.from({ length: width }, (_, i) =>
            r?.cells[i]
              ? md.turndown(r.cells[i]).replace(/\|/g, '\\|').replace(/\n+/g, '<br>')
              : '',
          ),
        );
      return block([row(header), line(Array(width).fill('---')), ...rows.map(row)].join('\n'));
    },
  });
  return { file, markdown: front + md.turndown(root).replaceAll('\u200b', '') + '\n', assets };
}

export function setupExport(send, state) {
  const panel = $('exportPanel'),
    scope = $('exportScope'),
    start = $('startExport');
  const report = $('exportReport'),
    cancel = $('cancelExport');
  const format = $('exportFormat');
  const choose = $('chooseExportFolder'), path = $('exportPath');
  let destination;
  choose.onclick = () => {
    choose.disabled = start.disabled = true;
    send('exportFolder');
  };
  const clipboard = $('exportClipboard');
  let batch, selections, singleNote;
  const option = (value) => scope.querySelector('option[value="' + value + '"]');
  function refresh() {
    const pdf = format.value === 'pdf';
    if (pdf) clipboard.checked = false;
    clipboard.disabled = pdf;
    $('pdfHint').hidden = !pdf;
    $('exportDestination').hidden = $('fileExportHint').hidden = clipboard.checked;
    $('clipboardHint').hidden = !clipboard.checked;
    start.textContent = clipboard.checked ? 'Copy' : 'Export';
    const empty = !selections[scope.value]?.length;
    start.disabled = empty || (!clipboard.checked && !destination);
    report.textContent = empty ? 'No notes to export.' : '';
  }
  format.onchange = clipboard.onchange = scope.onchange = refresh;
  function finish(message) {
    batch = null;
    choose.disabled = format.disabled = false;
    scope.disabled = singleNote;
    refresh();
    report.textContent = message;
    cancel.textContent = 'Close';
  }
  async function copySelection(job, loaded) {
    try {
      const parts = job.parts;
      while (job.index < job.list.length) {
        const key = job.list[job.index];
        const note = loaded ?? job.notes[key];
        loaded = null;
        if (note.summaryOnly) {
          send('exportSource', {id:key, clipboard:true});
          return;
        }
        const doc = exportNote(note, 'note.' + format.value, new Map(), true);
        parts.push(doc.markdown ?? doc.html);
        report.textContent = 'Preparing ' + ++job.index + ' / ' + job.list.length;
      }
      // Keep a single HTML document with one section per note.
      const text = format.value === 'md' ? parts.join('\n') :
        parts.map((html,i) => {
          if (i) html = html.slice(html.indexOf('<body>') + 6);
          return i === parts.length - 1 ? html : html.slice(0,html.lastIndexOf('</body>'));
        }).join('\n<hr>\n');
      const copied = await copyText(text);
      if (job === batch) finish(copied ? 'Copied to clipboard.' : 'Could not access the clipboard. Try again.');
    } catch (e) {
      if (job === batch) finish(e.message);
    }
  }
  window.openMarkdownExport = (target) => {
    const { ready, id: active, keys, results, notes } = state();
    const id = target ?? active;
    if (target != null && (!notes[target] || notes[target].deleted)) return;
    option('current').textContent = target != null ? notes[target].title || 'Untitled' : 'Current note';
    singleNote = target != null;
    scope.disabled = singleNote;
    if (!ready || document.querySelector('dialog[open]')) return;
    clipboard.checked = false;
    destination = null;
    path.textContent = 'No folder selected';
    selections = { current: id ? [id] : [], results, all: keys };
    option('current').disabled = !id;
    option('results').disabled = !results;
    option('results').textContent =
      'Current search results' + (results ? ' (' + results.length + ')' : '');
    option('all').textContent = 'All notes (' + keys.length + ', excluding Trash)';
    scope.value = target != null ? 'current' : results ? 'results' : id ? 'current' : 'all';
    scope.onchange();
    cancel.textContent = 'Cancel';
    panel.showModal();
  };
  start.onclick = () => {
    if ((!destination && !clipboard.checked) || batch) return;
    const { notes } = state();
    const list = selections[scope.value];
    if (!list?.length || list.some((key) => !notes[key] || notes[key].deleted)) {
      report.textContent = 'The selection is no longer available. Reopen Export.';
      return;
    }
    batch = { list, index: 0, notes: { ...notes } };
    start.disabled = choose.disabled = scope.disabled = format.disabled = true;
    cancel.textContent = 'Cancel';
    clipboard.disabled = true;
    if (clipboard.checked) {
      batch.parts = [];
      return copySelection(batch);
    }
    send('exportBegin', {
      format: format.value,
      titles: list.map(k => (notes[k].title || 'Untitled').normalize('NFC')),
    });
  };
  cancel.onclick = () => panel.close();
  panel.onclose = () => {
    send('exportClose');
    batch = null;
    choose.disabled = scope.disabled = format.disabled = false;
  };
  return ({ data, error }) => {
    if (!panel.open) return;
    if (data && 'folder' in data) {
      destination = data.folder;
      path.textContent = destination || 'No folder selected';
      choose.disabled = false;
      scope.onchange();
      return;
    }
    if (!batch) return;
    if (batch.parts) {
      if (error || !data?.source) return finish(error || 'Note unavailable.');
      return copySelection(batch,data.source);
    }
    if (error || data?.done || data?.cancelled) {
      return finish(error || (data.done ? 'Exported to ' + data.path : 'Export cancelled.'));
    }
    if (data?.files) batch.names = new Map(batch.list.map((key,i) => [key,data.files[i]]));
    const { names, list, index, notes } = batch;
    const key = list[index];
    if (notes[key].summaryOnly && !data?.source) {
      send('exportSource', { id: key });
      return;
    }
    try {
      report.textContent = 'Exporting ' + ++batch.index + ' / ' + list.length;
      send('exportNote', {
        ...exportNote(data?.source ?? notes[key], names.get(key), names),
        last: batch.index === list.length,
      });
    } catch (e) {
      send('exportCancel');
      finish(e.message);
    }
  };
}

// Shared offline document for HTML and paginated PDF.
function richDocument(root, head) {
  root
    .querySelectorAll('.mermaidSource,meta,link,base,form,video,audio,source')
    .forEach((n) => n.remove());
  for (const input of root.querySelectorAll('input')) {
    if (input.type !== 'checkbox') input.remove();
    else input.disabled = true;
  }
  for (const image of root.querySelectorAll('img')) {
    image.removeAttribute('srcset');
    image.removeAttribute('loading');
    if (!/^data:image\//i.test(image.getAttribute('src') || ''))
      image.replaceWith(image.alt || '[External image]');
  }
  const body = clean.sanitize(root.innerHTML, {
    USE_PROFILES: { html: true },
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'meta', 'base', 'link'],
    FORBID_ATTR: ['contenteditable', 'autofocus', 'ping', 'srcset', 'download', 'action'],
  });
  const escape = (text) => {
    const span = document.createElement('span');
    span.textContent = text;
    return span.innerHTML;
  };
  const meta = [
    head.created && 'Created ' + head.created.slice(0, 10),
    head.modified && 'Modified ' + head.modified.slice(0, 10),
    head.tags.join(' · '),
  ]
    .filter(Boolean)
    .join('   /   ');
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(head.title)}</title><style>
body{max-width:900px;margin:3rem auto;padding:0 6%;font:16px/1.6 system-ui,sans-serif;color:#203047;overflow-wrap:anywhere}
header{border-bottom:1px solid #dce2eb;margin-bottom:1.5em;padding-bottom:1em;color:#607089;font-size:.85em}
header h1{color:#152a42;font-size:2em;line-height:1.25;margin:0 0 .4em}
[data-photo]{display:inline-block;max-width:100%;text-align:center}
[data-caption]{display:block;font-size:0.9em;color:#596477;margin:4px 0 8px}
img,table{max-width:100%!important}img{height:auto}table{border-collapse:collapse}
td,th{border:1px solid #bfcada;padding:.4em .7em}
pre{background:#f5f7fa;padding:1em;white-space:pre-wrap;overflow-wrap:anywhere;border-radius:6px}
blockquote{margin-left:0;border-left:3px solid #9db1cb;padding-left:1em}
a{color:#145c9c}.hljs-keyword,.hljs-type{color:#8133ab}.hljs-string,.hljs-title{color:#2852ab}.hljs-comment{color:#60768b}
.task:has(input:checked){text-decoration:line-through;color:#607089}
@page{size:A4;margin:18mm}
@media print{body{margin:0;padding:0;font-size:11pt;print-color-adjust:exact;-webkit-print-color-adjust:exact}
img{max-height:245mm;object-fit:contain}tr,img{break-inside:avoid}h1,h2,h3{break-after:avoid}}
</style></head><body><header><h1>${escape(head.title)}</h1>${escape(meta)}</header>
<main>${body}</main></body></html>`;
}
