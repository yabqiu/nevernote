import { parse } from 'yaml';
import { Marked } from 'marked';

import types from './attachment-types.txt';

const attachmentTypes = new Set(types.trim().split(/\s+/));
const isAttachment = path => attachmentTypes.has(path.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase());
const markdown = new Marked({
  // Preserve single newlines as editor soft breaks, distinct from blank-line paragraphs.
  gfm: true,
  breaks: true,
  tokenizer: {
    // Only delegate double tildes to Marked. Single ones often start shell paths.
    del(src) {
      if (src.startsWith('~~')) return false;
    },
  },
  extensions: [
    {
      name: 'wikiImage',
      level: 'inline',
      start(src) {
        return src.indexOf('![[');
      },
      tokenizer(src) {
        const m =
          /^!\[\[([^\]\n|]+\.[a-z0-9]+)(?:\|([^\]\n]*))?\]\]/i.exec(src);
        if (m && (isAttachment(m[1]) || /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i.test(m[1]))) return { type: 'wikiImage', raw: m[0], path: m[1], size: m[2] };
      },
      renderer(token) {
        const img = document.createElement('img');
        img.setAttribute(
          'src',
          encodeURI(token.path).replaceAll('#', '%23').replaceAll('?', '%3F'),
        );
        const size = /^(\d+)(?:x\d+)?$/.exec(token.size || '');
        if (size) img.style.width = size[1] + 'px';
        return img.outerHTML;
      },
    },
  ],
});

function imagePath(img) {
  const src = img.getAttribute('src') || '';
  if (/^data:image\//i.test(src)) return null;
  try {
    return decodeURIComponent(src.split(/[?#]/)[0]);
  } catch {
    return src;
  }
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
}
import { splitTags, unique } from './tags.js';
import { codeLanguage, highlight } from './code-blocks.js';

function timestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = Math.abs(value) < 1e11 ? value * 1000 : value;
    return Number.isFinite(new Date(ms).getTime()) ? Math.trunc(ms) : null;
  }
  if (typeof value !== 'string') return null;
  const date = value.trim().replace(/^(\d{4}-\d\d-\d\d)$/, '$1T00:00:00');
  // Evernote exports use a local 12-hour time, which is not ISO 8601.
  const english = date.match(
    /^([a-z]+)\s+(\d{1,2}),\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)$/i,
  );
  if (english) {
    const [, name, day, year, hour, minute, second = '0', period] = english;
    const month = 'jan feb mar apr may jun jul aug sep oct nov dec'
      .split(' ')
      .indexOf(name.slice(0, 3).toLowerCase());
    if (month < 0 || +hour < 1 || +hour > 12 || +minute > 59 || +second > 59) return null;
    const h = (+hour % 12) + (period.toLowerCase() === 'pm' ? 12 : 0);
    const result = new Date(+year, month, +day, h, +minute, +second);
    return result.getMonth() === month ? result.getTime() : null;
  }
  const ms = Date.parse(date);
  return Number.isFinite(ms) ? ms : null;
}

function tags(values) {
  return unique(
    values
      .flatMap((v) => splitTags(String(v)))
      .map((t) => t.replace(/^#/, '').trim())
      .filter(Boolean),
  );
}

// Some exports mix unfenced Vue templates with prose. Protect examples
// before Markdown can interpret their tags as live HTML or discard scripts.
function protectVueExamples(body) {
  if (!/\bnew\s+Vue\s*\(|\bv-(?:bind|on|if|for|html|model|show)\b/.test(body)) return body;
  const lines = body.split('\n');
  let fence;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      if (fence.test(line)) fence = null;
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      fence = new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}\\s*$');
      continue;
    }
    if (/^\s*<script\b/i.test(line)) {
      let end = i;
      while (end < lines.length && !/<\/script>\s*$/i.test(lines[end])) end++;
      if (end < lines.length) {
        const source = lines.slice(i, end + 1).join('\n').replace(/\\([_=>*])/g, '$1');
        const delimiter = '~'.repeat(Math.max(3, ...(source.match(/~+/g) || []).map(s => s.length + 1)));
        lines.splice(i, end - i + 1, delimiter + 'xml\n' + source + '\n' + delimiter);
        continue;
      }
    }
    if (/\bv-\w+|\{\{|<var\s+vm\b/.test(line) ||
        (/^\s*<div\b/i.test(line) && lines[i + 1]?.includes('{{')) ||
        (/^\s*<\/div>\s*$/i.test(line) && lines[i - 1]?.includes('{{'))) {
      lines[i] = line.replace(/`+[^`]*`+|<(?=\/?[a-z][\w-]*(?:\s|\\?>)|!)/gi,
        token => token === '<' ? '&lt;' : token);
    }
  }
  return lines.join('\n');
}

function readNote(file, sanitize) {
  const source = file.text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const header = source.match(/^---[ \t]*\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\n|$)/m);
  const meta = new Map();
  let body = source;
  if (header?.index === 0) {
    const fields = parse(header[1], { maxAliasCount: 20, logLevel: 'error' });
    if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
      for (const [name, value] of Object.entries(fields))
        meta.set(name.toLowerCase().replace(/[ _-]/g, ''), value);
      body = source.slice(header[0].length);
    }
  }
  const get = (...keys) => keys.map((k) => meta.get(k)).find((v) => v != null);
  const title = get('title', '标题');
  const createdAt = timestamp(
    get(
      'created',
      'createdat',
      'createddate',
      'datecreated',
      'creationdate',
      'ctime',
      'date',
      '创建日期',
      '创建时间',
    ),
  );
  const modifiedAt = timestamp(
    get(
      'modified',
      'modifiedat',
      'lastmodified',
      'modifieddate',
      'datemodified',
      'updated',
      'updatedat',
      'mtime',
      '修改日期',
      '修改时间',
      '最后修改时间',
    ),
  );
  const original = tags(['tags', 'tag', '标签'].flatMap((k) => meta.get(k) ?? []));
  const box = document.createElement('div');
  box.innerHTML = sanitize(markdown.parse(protectVueExamples(body)));
  for (const node of box.querySelectorAll('img, a[href]')) {
    const raw = node.getAttribute(node.matches('img') ? 'src' : 'href') || '';
    if (/^(?:[a-z]+:|\/)/i.test(raw)) continue;
    let path;
    try { path = decodeURIComponent(raw.split(/[?#]/)[0]); } catch { continue; }
    if (!isAttachment(path)) continue;
    const link = document.createElement('a');
    link.dataset.importFile = path;
    link.textContent = node.textContent.trim() || path.split('/').pop();
    node.replaceWith(link);
  }
  const origin = get('source');
  const url = typeof origin === 'string' ? origin.trim() : '';
  if (/^https?:\/\//i.test(url) && URL.canParse(url)) {
    const line = document.createElement('p');
    const link = document.createElement('a');
    link.href = url;
    link.textContent = url;
    line.append('Source: ', link);
    box.append(line);
  }
  for (const code of box.querySelectorAll('pre > code'))
    highlight(code.parentElement, codeLanguage(code.parentElement), code.textContent);
  return {
    title:
      (typeof title === 'string' && title.trim()) ||
      file.name.replace(/\.(md|markdown|mdown)$/i, ''),
    original,
    createdAt,
    modifiedAt,
    box,
  };
}

export function importMarkdown(dialog, sanitize, dateFormat, defaultTags, commit) {
  let batch = [];
  dialog(
    'Import Markdown',
    `
    <div id="importForm">
      <button id="markdownFile" type="button">Drop Markdown files here or click to choose…</button>
      <label id="missingImages" hidden>Locate missing images
        <input type="file" id="imageFiles" multiple accept="image/*">
      </label>
      <div id="importPreview" aria-live="polite">Choose one or more files. Each file creates a new note.</div>
      <label>Additional tags for all notes (optional)
        <input id="extraTags" placeholder="Comma-separated tags" autocomplete="off">
      </label>
    </div>`,
    () => {
      const ready = batch.filter((entry) => entry.note);
      if (!ready.length) return;
      commit(
        ready.map(({ note }) => {
          const { original, box, ...data } = note;
          for (const img of box.querySelectorAll('img')) {
            const path = imagePath(img);
            if (path !== null) img.replaceWith(document.createTextNode('[Image: ' + path + ']'));
          }
          for (const link of box.querySelectorAll('a[data-import-file]')) {
            if (!link.dataset.attachment) link.replaceWith('[Attachment: ' + link.dataset.importFile + ']');
            else delete link.dataset.importFile;
          }
          data.html = box.innerHTML;
          box.style.cssText = 'position:fixed;left:-100vw';
          document.body.append(box);
          data.text = box.innerText.replaceAll(String.fromCharCode(8203), '');
          box.remove();
          return { ...data, tags: tags([...original, extra.value]).join(', ') };
        }),
      );
    },
    'Import',
  );
  const file = document.getElementById('markdownFile');
  const preview = document.getElementById('importPreview');
  const extra = document.getElementById('extraTags');
  extra.value = defaultTags;
  const ok = document.getElementById('ok');
  ok.disabled = true;
  const show = (t) => (t == null ? 'Unknown' : dateFormat.format(t));
  const missing = document.getElementById('missingImages');
  const files = document.getElementById('imageFiles');
  const send = (op, params = {}) => window.ipc.postMessage(JSON.stringify({ op, ...params }));
  file.onclick = () => send('pickMarkdown');
  function update(images = []) {
    let count = 0;
    missing.hidden = true;
    const summaries = batch.map(({ name, note }, i) => {
      if (!note) return name + ' — Skipped (check encoding or YAML)';
      count++;
      const unresolved = new Set();
      const all = note.box.querySelectorAll('img');
      let embedded = 0;
      for (const img of all) {
        img.removeAttribute('srcset');
        const path = imagePath(img);
        if (path !== null && Object.hasOwn(images[i] || {}, path)) img.src = images[i][path];
        if (imagePath(img) === null) embedded++;
        else unresolved.add(path);
      }
      const links = note.box.querySelectorAll('a[data-import-file]');
      const missingFiles = [];
      for (const link of links) {
        const path = link.dataset.importFile;
        const url = images[i]?.[path];
        if (url?.startsWith('data:application/octet-stream;base64,')) {
          link.dataset.attachment = url;
          link.dataset.filename = path.split('/').pop();
          link.title = /\.(pdf|txt)$/i.test(link.dataset.filename) ? 'Preview ' + link.dataset.filename : 'Save ' + link.dataset.filename + '…';
          link.contentEditable = 'false';
          link.href = '#';
        }
        if (!link.dataset.attachment) missingFiles.push(path);
      }
      if (unresolved.size) missing.hidden = false;
      return [
        batch.length > 1 ? name + ' → ' + note.title : note.title,
        'Created  ' + show(note.createdAt),
        'Last modified  ' + show(note.modifiedAt),
        'Tags  ' + (note.original.join(', ') || 'None'),
        'Images embedded  ' + embedded + ' / ' + all.length,
        ...(links.length ? ['Attachments embedded  ' + (links.length - missingFiles.length) + ' / ' + links.length] : []),
        ...(missingFiles.length ? ['Missing attachments will be saved as text references:', ...missingFiles] : []),
        ...(unresolved.size
          ? ['Missing images will be saved as text references:', ...unresolved]
          : []),
      ].join('\n');
    });
    if (batch.length > 1) summaries.unshift(count + ' of ' + batch.length + ' files ready');
    preview.textContent = summaries.join('\n\n');
    ok.textContent = batch.length > 1 ? 'Import ' + count + ' notes' : 'Import';
    ok.disabled = !count;
  }
  const reply = (data, imagesOnly) => {
    if (!file.isConnected) return;
    if (imagesOnly) return update(data);
    ok.disabled = true;
    missing.hidden = true;
    batch = (Array.isArray(data) ? data : [data]).map((source) => {
      try {
        return { name: source.name, note: readNote(source, sanitize) };
      } catch {
        return { name: source.name || 'Unreadable file' };
      }
    });
    preview.textContent = 'Loading images and attachments…';
    const paths = batch.map(({ note }) =>
      note
        ? [...new Set([
            ...Array.from(note.box.querySelectorAll('img'), imagePath).filter(Boolean),
            ...Array.from(note.box.querySelectorAll('a[data-import-file]'), a => a.dataset.importFile),
          ])]
        : [],
    );
    send('resolveImages', { paths });
  };
  files.onchange = async () => {
    const selected = batch;
    const images = batch.map(() => Object.create(null));
    ok.disabled = true;
    try {
      for (const f of files.files) {
        if (!f.type.startsWith('image/')) continue;
        const targets = [];
        selected.forEach(({ note }, i) => {
          if (!note) return;
          const paths = new Set(Array.from(note.box.querySelectorAll('img'), imagePath));
          for (const path of paths)
            if (path && path.split('/').pop().normalize() === f.name.normalize())
              targets.push({ i, path });
        });
        // Never guess which note owns a missing image with an ambiguous basename.
        if (targets.length === 1) {
          const { i, path } = targets[0];
          images[i][path] = await readImage(f);
        }
      }
      if (batch === selected) update(images);
    } catch {
      if (batch === selected) {
        update();
        preview.textContent += '\nCannot read images. Please try again.';
      }
    }
    files.value = '';
  };
  window.markdownReply = reply;
  const modal = document.getElementById('modal');
  // A previous dialog's close event may arrive after the next import opens.
  modal.addEventListener('close', function cleanup() {
    if (file.isConnected && modal.open) return;
    modal.removeEventListener('close', cleanup);
    if (window.markdownReply === reply) delete window.markdownReply;
  });
}
