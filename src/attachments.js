import packed from './pdf-assets.js';
import { toast } from './feedback.js';

const $ = (id) => document.getElementById(id);
const bytes = (data) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
let renderer;
async function loadPDF() {
  const stream = new Blob([bytes(packed)]).stream().pipeThrough(new DecompressionStream('gzip'));
  const [library, worker] = await new Response(stream).json();
  const script = document.createElement('script');
  script.textContent = library;
  document.head.append(script);
  script.remove();
  const pdf = window.nevernotePDF;
  const url = URL.createObjectURL(new Blob([worker], { type: 'text/javascript' }));
  pdf.GlobalWorkerOptions.workerPort = new Worker(url);
  URL.revokeObjectURL(url);
  return pdf;
}

const imageType = type => /^image\/(png|jpeg|gif|webp)$/i.test(type);
function droppedType(file) {
  if (imageType(file.type)) return file.type.toLowerCase();
  const ext = file.name.split('.').pop().toLowerCase();
  if (/^(pdf|txt)$/.test(ext)) return 'application/octet-stream';
  const type = 'image/' + (ext === 'jpg' ? 'jpeg' : ext);
  return imageType(type) ? type : null;
}

export function setupAttachments(edit, currentNote, send, insert) {
  function target(x, y) {
    const note = currentNote();
    if (
      !note ||
      document.querySelector('dialog[open]') ||
      !edit.contains(document.elementFromPoint(x, y))
    )
      return;
    const point = document.caretPositionFromPoint?.(x, y);
    let range = point ? document.createRange() : document.caretRangeFromPoint?.(x, y);
    if (point) range.setStart(point.offsetNode, point.offset);
    if (!range || !edit.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(edit);
      range.collapse(false);
    }
    const block = range.startContainer.parentElement?.closest('a,pre,[contenteditable=false]');
    if (block && edit.contains(block)) range.setStartAfter(block);
    range.collapse(true);
    return (files) => {
      if (!files) return toast('Cannot read attachments. Drop up to 32 MB at a time.', true);
      if (
        note !== currentNote() ||
        !edit.contains(range.startContainer) ||
        document.querySelector('dialog[open]')
      )
        return toast('Note changed. Drop the files again.', true);
      const box = document.createElement('div');
      for (const { name, data } of files) {
        if (data.startsWith('data:image/')) {
          const image = document.createElement('img');
          image.src = data;
          box.append(image);
          continue;
        }
        const link = document.createElement('a');
        link.href = '#';
        link.dataset.filename = name;
        link.dataset.attachment = data;
        link.contentEditable = 'false';
        link.title = 'Preview ' + name;
        link.textContent = name;
        box.append(link, '\u00a0');
      }
      insert(range, box.innerHTML, box.lastChild?.nodeName === 'IMG');
    };
  }
  window.attachmentDrop = (x, y, physical) => {
    const scale = physical ? devicePixelRatio : 1;
    const accept = target(x / scale, y / scale);
    if (!accept) return;
    window.insertAttachments = (files) => {
      delete window.insertAttachments;
      accept(files);
    };
    send('readAttachments');
  };
  edit.ondragover = (e) => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  };
  edit.ondrop = async (e) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    const accept = target(e.clientX, e.clientY);
    if (!accept || !files.length || !files.every(droppedType)) return;
    if (files.reduce((n, f) => n + f.size, 0) > 32 * 1024 * 1024) return accept(null);
    try {
      accept(
        await Promise.all(
          files.map(
            (file) =>
              new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () =>
                  resolve({
                    name: file.name,
                    data: 'data:' + droppedType(file) + ';base64,' + reader.result.split(',')[1],
                  });
                reader.onerror = reject;
                reader.readAsDataURL(file);
              }),
          ),
        ),
      );
    } catch {
      accept(null);
    }
  };

  const dialog = $('filePreview'),
    body = $('fileBody'),
    status = $('fileStatus');
  let session;
  $('fileClose').onclick = () => dialog.close();
  dialog.onclose = () => {
    session?.task?.destroy();
    session = null;
    body.replaceChildren();
    $('fileSave').onclick = null;
  };
  return async (name, data) => {
    const save = () => send('saveAttachment', { name, data });
    if (!/\.(pdf|txt)$/i.test(name)) return save();
    const pdf = /\.pdf$/i.test(name);
    const active = (session = {});
    $('fileName').textContent = name;
    $('fileSave').onclick = save;
    $('filePages').hidden = !pdf;
    $('filePrev').disabled = $('fileNext').disabled = true;
    status.textContent = '';
    body.textContent = 'Loading…';
    dialog.showModal();
    try {
      const raw = bytes(data.split(',')[1]);
      if (!pdf) {
        const encoding =
          raw[0] === 255 && raw[1] === 254
            ? 'utf-16le'
            : raw[0] === 254 && raw[1] === 255
              ? 'utf-16be'
              : 'utf-8';
        body.textContent = new TextDecoder(encoding).decode(raw);
        return;
      }
      const lib = await (renderer ??= loadPDF());
      if (session !== active) return;
      active.task = lib.getDocument({
        data: raw,
        isEvalSupported: false,
        useSystemFonts: true,
        useWasm: false,
      });
      active.task.onPassword = () => {
        if (active === session)
          body.textContent = 'Password-protected PDF. Save a copy to open it externally.';
        active.task.destroy();
      };
      const doc = await active.task.promise;
      async function render(number) {
        if (session !== active) return;
        $('filePrev').disabled = $('fileNext').disabled = true;
        try {
          const page = await doc.getPage(number);
          if (session !== active) return;
          const size = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({
            scale: Math.min(
              4096 / Math.max(size.width, size.height),
              ((body.clientWidth - 32) * devicePixelRatio) / size.width,
            ),
          });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvas, viewport }).promise;
          if (session !== active) return;
          body.replaceChildren(canvas);
          body.scrollTop = 0;
          status.textContent = number + ' / ' + doc.numPages;
          $('filePrev').onclick = () => render(number - 1);
          $('fileNext').onclick = () => render(number + 1);
          $('filePrev').disabled = number === 1;
          $('fileNext').disabled = number === doc.numPages;
        } catch {
          if (session === active) body.textContent = 'Cannot display this page.';
        }
      }
      await render(1);
    } catch {
      if (session === active && !active.task?.destroyed)
        body.textContent = 'Preview unavailable. Save a copy to open this file externally.';
    }
  };
}
