import { setupMaximize } from './maximize.js';
import packed from './drawing-assets.js';

// The iframe has its own CSS scope. Mirror only the app palette.
function applyPalette(doc) {
  const host = document.documentElement;
  const colors = getComputedStyle(host);
  for (const name of ['paper','rail','hover','active','accent','strong','text','line','muted'])
    doc.documentElement.style.setProperty('--ui-'+name, colors.getPropertyValue('--ui-'+name));
  return host.dataset.theme === 'dark' ? 'dark' : 'light';
}

const boardStyles = `
  html,body,#board {height:100%;margin:0;overflow:hidden;background:var(--ui-paper)}
  #board .excalidraw, #board .excalidraw.theme--dark {
    --island-bg-color:var(--ui-paper);
    --color-surface-lowest:var(--ui-paper);
    --color-surface-low:var(--ui-rail);
    --color-surface-mid:var(--ui-hover);
    --color-surface-high:var(--ui-line);
    --color-on-surface:var(--ui-text);
    --color-primary:var(--ui-accent);
    --color-primary-darker:var(--ui-strong);
    --color-primary-light:var(--ui-hover);
    --color-primary-light-darker:var(--ui-active);
    --color-surface-primary-container:var(--ui-active);
    --color-on-primary-container:var(--ui-strong);
    --button-hover-bg:var(--ui-hover);
    --button-active-bg:var(--ui-active);
    --icon-fill-color:var(--ui-text);
    --text-primary-color:var(--ui-text);
    --popup-text-color:var(--ui-text);
    --text-secondary-color:var(--ui-muted);
  }
`;

export async function drawingDialog(image, dialog, commit) {
  dialog(image ? 'Edit drawing' : 'Drawing',
    `<iframe title="Excalidraw" id="boardFrame"></iframe>
     <div class="drawingOptions">
       <span role="status">Loading drawing…</span>
       <label for="drawingPaper">Background</label>
       <select id="drawingPaper" disabled>
         <option value="auto">Follow app</option>
         <option value="custom">Custom</option>
       </select>
       <input id="drawingColor" type="color" aria-label="Custom background" value="#ffffff" hidden>
     </div>`,
    () => {}, image ? 'Update' : 'Insert', 'drawing');
  const frame = document.getElementById('boardFrame');
  const status = frame.nextElementSibling.querySelector('[role=status]');
  const paper = document.getElementById('drawingPaper');
  const color = document.getElementById('drawingColor');
  let current;
  function showPaper(value) {
    if (!value || current === value) return;
    current = value;
    color.hidden = value === 'transparent';
    paper.value = color.hidden ? 'auto' : 'custom';
    if (/^#[a-f0-9]{6}$/i.test(value)) color.value = value;
  }
  paper.onchange = () => frame.contentWindow.setPaper(paper.value === 'auto' ? 'transparent' : color.value);
  color.oninput = () => frame.contentWindow.setPaper(color.value);
  const modal = frame.closest('dialog');
  setupMaximize(modal.querySelector('.drawingOptions'), 'expandDrawing', 'drawing');
  const ok = document.getElementById('ok');
  const observer = new MutationObserver(() => {
    if (frame.isConnected) frame.contentWindow.setBoardTheme(applyPalette(frame.contentDocument));
  });
  ok.disabled = true;
  modal.addEventListener('close', () => {
    observer.disconnect();
    frame.contentWindow?.unmountBoard?.();
    frame.remove();
    if (ok.onclick === submit) ok.onclick = null;
  }, {once:true});
  async function submit() {
    ok.disabled = true;
    try {
      const result = await frame.contentWindow.snapshot();
      if (!modal.open || !frame.isConnected) return;
      modal.close();
      const img = image || document.createElement('img');
      img.alt = 'Drawing';
      img.title = 'Double-click to edit drawing';
      img.dataset.drawing = result.data;
      img.dataset.drawingPaper = result.transparent ? 'auto' : 'custom';
      img.src = result.src;
      commit(img);
    } catch (error) {
      status.textContent = error.message;
      ok.disabled = false;
    }
  }
  ok.onclick = submit;
  try {
    const bytes = Uint8Array.from(atob(packed), c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const [css, script] = await new Response(stream).json();
    if (!frame.isConnected || !modal.open) return;
    const doc = frame.contentDocument;
    doc.body.innerHTML = '<div id="board"></div>';
    const style = doc.createElement('style');
    style.textContent = css + boardStyles;
    doc.head.append(style);
    const js = doc.createElement('script');
    js.textContent = script;
    doc.body.append(js);
    frame.contentWindow.mountBoard(image?.dataset.drawing, applyPalette(doc), image?.dataset.drawingPaper, showPaper, () => {
      paper.disabled = false;
      observer.observe(document.documentElement, {attributeFilter:['data-theme']});
      status.textContent = '';
      ok.disabled = false;
      frame.contentWindow.focus();
    });
  } catch (error) {
    status.textContent = 'Unable to open drawing. ' + error.message;
  }
}
