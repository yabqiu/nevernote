import { setupMaximize } from './maximize.js';
import { diagramStyles, newDiagramSource, themedSource } from './diagram-style.js';
import mermaid from 'mermaid';
import { paintMermaid } from './mermaid-highlight.js';

function setupSplit(prefs) {
  const handle = document.getElementById('diagramSplit');
  const editor = handle.parentElement;
  const layout = document.getElementById('diagramLayout');
  const saved = prefs.mermaidLayout;
  const shares = {side:43, stacked:50};
  for (const key of Object.keys(shares)) {
    if (saved?.[key] > 0 && saved[key] < 100 && Number.isFinite(saved[key])) shares[key] = saved[key];
  }
  let axis, size, offset, current;
  let preferStacked = typeof saved?.stackedLayout === 'boolean' ? saved.stackedLayout : undefined;
  function remember() {
    if (!layout.disabled) preferStacked = axis === 'stacked';
    shares[axis] = current;
    prefs.saveMermaidLayout({...shares, stackedLayout: preferStacked});
  }
  function resize(value) {
    if (!size) return;
    const stacked = axis === 'stacked';
    const min = Math.ceil(100 * (stacked ? 120 : 220) / size);
    const max = Math.floor(100 * (size - (stacked ? 135 : 250)) / size);
    current = Math.max(min, Math.min(max, value));
    editor.style.setProperty('--source-size', size * current / 100 + 'px');
    handle.setAttribute('aria-valuemin', min);
    handle.setAttribute('aria-valuemax', max);
    handle.setAttribute('aria-valuenow', Math.round(current));
  }
  function arrange() {
    const narrow = editor.clientWidth < 500;
    const stacked = narrow || (preferStacked ?? (window.innerWidth <= 680));
    layout.disabled = narrow;
    layout.title = narrow ? 'Widen the window for side-by-side layout'
      : stacked ? 'Switch to side-by-side layout' : 'Switch to stacked layout';
    layout.setAttribute('aria-label', layout.title);
    layout.querySelector('path').setAttribute('d', stacked ? 'M12 4v16' : 'M3 12h18');
    axis = stacked ? 'stacked' : 'side';
    editor.classList.toggle('stacked', stacked);
    handle.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
    handle.setAttribute('aria-label', stacked ? 'Mermaid source height' : 'Mermaid source width');
    size = stacked ? editor.clientHeight - handle.offsetHeight : editor.clientWidth - handle.offsetWidth;
    resize(shares[axis]);
  }
  layout.onclick = () => {
    preferStacked = axis !== 'stacked';
    arrange();
    remember();
  };
  const position = e => axis === 'stacked' ? e.clientY : e.clientX;
  const start = el => el.getBoundingClientRect()[axis === 'stacked' ? 'top' : 'left'];
  handle.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary) return;
    offset = position(e) - start(handle);
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
  };
  handle.onpointermove = e => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    resize(100 * (position(e) - start(editor) - offset) / size);
  };
  handle.onlostpointercapture = () => {
    handle.classList.remove('dragging');
    remember();
  };
  handle.ondblclick = () => {
    resize(axis === 'stacked' ? 50 : 43);
    remember();
  };
  handle.onkeydown = e => {
    const [back, forward] = axis === 'stacked' ? ['ArrowUp','ArrowDown'] : ['ArrowLeft','ArrowRight'];
    if (![back,forward,'Home','End'].includes(e.key)) return;
    e.preventDefault();
    resize(e.key === 'Home' ? 0 : e.key === 'End' ? 100 : current + (e.key === back ? -2 : 2));
    remember();
  };
  setupMaximize(document.getElementById('templatePicker'), 'expandDiagram', 'Mermaid diagram', arrange);
  const observer = new ResizeObserver(arrange);
  observer.observe(editor);
  arrange();
  return observer;
}

const templates = {
  Flowchart: `flowchart TD
    A([Draft article]) --> B[Peer review]
    B --> C{Decision}
    C -->|Approve| D([Publish])
    C -->|Request changes| E[Revise draft]
    E --> B
    C -->|Reject| F([Archive])`,
  'Simple flowchart': `flowchart TD
    A([Start]) --> B[Process]
    B --> C([End])`,
  'Sequence diagram': `sequenceDiagram
    actor User
    participant App
    participant Server
    User->>App: Open note
    App->>Server: Fetch latest version
    alt Online
        Server-->>App: Return note
    else Offline
        App->>App: Load cached copy
    end
    App-->>User: Display note`,
  'Class diagram': `classDiagram
    Notebook "1" *-- "*" Note : contains
    Note "*" -- "*" Tag : uses
    class Notebook {
        +String name
        +addNote()
    }
    class Note {
        +String title
        +String body
        +save()
    }
    class Tag {
        +String label
    }`,
  'State diagram': `stateDiagram-v2
    [*] --> Draft
    Draft --> Review : Submit
    Review --> Draft : Revise
    Review --> Published : Approve
    Published --> Archived : Retire
    Archived --> [*]`,
  'ER diagram': `erDiagram
    CUSTOMER ||--o{ ORDERS : places
    ORDERS ||--|{ ITEM : includes
    CUSTOMER {
        int id PK
        string name
    }
    ORDERS {
        int id PK
        int customer_id FK
        date placed
    }
    ITEM {
        int id PK
        int order_id FK
        int quantity
    }`,
  'Gantt chart': `gantt
    title Product launch
    dateFormat YYYY-MM-DD
    axisFormat %b %d
    tickInterval 3day
    section Planning
    Research :done, research, 2026-03-02, 3d
    Design :active, design, after research, 4d
    section Delivery
    Development :dev, after design, 7d
    Testing :test, after dev, 3d
    Launch :milestone, after test, 0d`,
  'Pie chart': `pie showData
    title Weekly hours
    "Development" : 20
    "Planning" : 8
    "Meetings" : 7
    "Learning" : 5`,
};
let serial = 0;
mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  suppressErrorRendering: true,
  htmlLabels: false,
  theme: 'default',
  // Use a stable coordinate system even in narrow preview windows.
  gantt: { useWidth: 720, leftPadding: 104, rightPadding: 80,
    barHeight: 30, barGap: 9, fontSize: 15, sectionFontSize: 15, topPadding: 60 },
  themeVariables: {
    pie1: '#8bc4f6', pie2: '#9bdacf', pie3: '#ffcf8a', pie4: '#c4b5f5',
    pie5: '#f6aebd', pie6: '#a8d5ec', pieOpacity: '1',
    pieStrokeColor: '#ffffff', pieStrokeWidth: '3px', pieOuterStrokeWidth: '0px',
    pieSectionTextColor: '#19344c', pieLegendTextColor: '#30465d',
    pieTitleTextColor: '#19344c', pieTitleTextSize: '21px',
  },
  fontFamily: 'system-ui, sans-serif',
  maxTextSize: 50000,
  maxEdges: 500,
});

export function prepareFlow(chart) {
  chart.contentEditable = 'false';
  chart.tabIndex = 0;
  chart.removeAttribute('title');
  chart.setAttribute('role', 'button');
  chart.setAttribute('aria-label', 'Edit Mermaid diagram');
}

function sourceOf(chart) {
  const original = chart.querySelector('.mermaidSource');
  if (original) return original.textContent;
  // Convert legacy linear flows in memory only. Cancel leaves their HTML untouched.
  const nodes = Array.from(chart.children)
    .filter((node, i) => !(i % 2 && node.textContent.trim() === '↓'))
    .map((node, i) => {
      const label = node.innerText
        .replace(/\s+/g, ' ')
        .trim()
        .replaceAll('#', '#35;')
        .replaceAll('"', '#quot;');
      return 'S' + i + '["' + label + '"]';
    });
  return 'flowchart TD\n    ' + nodes.join(' --> ');
}

// Thin crowded labels in the rendered image only. Keep the source and task dates intact.
function spaceGanttDates(svg) {
  if (!svg.includes('aria-roledescription="gantt"')) return svg;
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const grids = doc.querySelectorAll('g.grid');
  if (!grids.length) return svg;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = '14px system-ui';
  for (const grid of grids) {
    let right = -Infinity;
    for (const tick of grid.querySelectorAll('g.tick')) {
      const text = tick.querySelector('text');
      const x = tick.getAttribute('transform')?.match(/translate\(([-.\d]+)/);
      if (!text || !x) continue;
      const center = Number(x[1]);
      const half = ctx.measureText(text.textContent).width / 2;
      if (center - half < right + 12) {
        tick.remove();
        continue;
      }
      right = center + half;
      text.style.fontSize = '14px';
      text.style.stroke = 'none';
      const line = tick.querySelector('line');
      if (line) line.style.stroke = '#bbc7d6';
    }
  }
  return new XMLSerializer().serializeToString(doc.documentElement);
}

function imageUrl(svg) {
  const bytes = new TextEncoder().encode(svg);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return 'data:image/svg+xml;base64,' + btoa(binary);
}

async function renderDiagram(source) {
  const {svg} = await mermaid.render('nnDiagram' + ++serial, themedSource(source));
  const root = new DOMParser().parseFromString(svg,'image/svg+xml').documentElement;
  root.style.backgroundColor = 'transparent';
  return new XMLSerializer().serializeToString(root);
}

// A theme change is local presentation. Preserve the original embedded SVG on save.
const originals = new WeakMap();
export function editorHTML(edit) {
  const images = edit.querySelectorAll('[data-flow] img');
  if (!Array.from(images).some(img=>originals.has(img))) return edit.innerHTML;
  const copy = edit.cloneNode(true);
  copy.querySelectorAll('[data-flow] img').forEach((img,i)=>{
    if (originals.has(images[i])) img.src = originals.get(images[i]);
  });
  return copy.innerHTML;
}
let revision = 0;
export async function refreshDiagrams() {
  const current = ++revision;
  for (const chart of document.querySelectorAll('#edit [data-flow]')) {
    const img = chart.querySelector('img'), source = chart.querySelector('.mermaidSource')?.textContent;
    if (!img || !source || !img.isConnected) continue;
    try {
      const svg = await renderDiagram(source);
      if (current !== revision) return;
      if (!img.isConnected) continue;
      if (!originals.has(img)) originals.set(img,img.src);
      img.src = imageUrl(spaceGanttDates(svg));
    } catch { /* Keep the embedded image for unsupported legacy syntax. */ }
  }
}
function watchTheme(callback) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement,{attributeFilter:['data-theme']});
  return observer;
}
watchTheme(refreshDiagrams);

function saveSVG(send, url) {
  send('saveAttachment', {
    name: 'Diagram.svg',
    data: url.replace('data:image/svg+xml;base64,', 'data:application/octet-stream;base64,'),
  });
}

export async function exportDiagram(chart, send) {
  const svg = await renderDiagram(sourceOf(chart));
  saveSVG(send, imageUrl(spaceGanttDates(svg)));
}

export function diagramDialog(chart, dialog, apply, prefs, send) {
  let revision = 0,
    timer,
    rendered;
  const modal = document.getElementById('modal'),
    ok = document.getElementById('ok');
  dialog(
    chart ? 'Edit Mermaid diagram' : 'Mermaid diagram',
    `<div id="templatePicker">
      <button type="button" id="diagramLayout" aria-controls="diagramEditor">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="3"/><path/>
        </svg>
      </button>
      <label><span>Template</span> <select aria-label="Template" id="diagramTemplate"></select></label>
      <label><span>Direction</span>
        <select aria-label="Direction" id="diagramDirection">
          <option value="TD" aria-label="Top to bottom">↓</option>
          <option value="LR" aria-label="Left to right">→</option>
          <option value="RL" aria-label="Right to left">←</option>
          <option value="BT" aria-label="Bottom to top">↑</option>
        </select>
      </label>
      <label><span>Style</span> <select aria-label="Style" id="diagramLook">
        <option value="classic">Classic</option>
        <option value="handDrawn">Hand-drawn</option>
      </select></label>
      <label><input type="checkbox" id="diagramAuto"> Auto colors</label>
    </div>
    <section id="nodeColors" hidden aria-label="Node colors">
      <header><strong id="nodeName"></strong><button id="resetNode">Reset</button><button id="closeNode" aria-label="Close colors">×</button></header>
    </section>
    <div id="diagramEditor">
      <section>
        <div class="diagramBar"><label for="steps">Mermaid source</label></div>
        <div id="diagramCode">
          <div id="diagramLines" aria-hidden="true"></div>
          <div id="diagramInput">
            <pre id="diagramHighlight" aria-hidden="true"></pre>
            <textarea id="steps" autocapitalize="off" autocorrect="off" spellcheck="false" wrap="off"></textarea>
          </div>
        </div>
      </section>
      <div id="diagramSplit" role="separator" tabindex="0" aria-orientation="vertical"
        aria-label="Mermaid source width" aria-controls="diagramCode"
        title="Drag to resize or double-click to reset"></div>
      <section>
        <div class="diagramBar">Live preview
          <div id="diagramZoom">
            <button type="button" id="exportSVG" title="Export SVG" disabled>SVG ↓</button>
            <button type="button" id="zoomOut" aria-label="Zoom out">−</button>
            <button type="button" id="zoomFit" title="Fit diagram to preview">Fit</button>
            <button type="button" id="zoomIn" aria-label="Zoom in">+</button>
          </div>
        </div>
        <div id="diagramPreview"></div>
      </section>
    </div>
    <output id="diagramStatus" aria-live="polite"></output>`,
    () => {
      if (!rendered || rendered.source !== field.value) return;
      const box = document.createElement('div');
      box.dataset.flow = 'true';
      prepareFlow(box);
      // Display an inert SVG image; never inject diagram markup into editable HTML.
      const source = document.createElement('span');
      source.className = 'mermaidSource';
      source.textContent = rendered.source;
      box.append(source, rendered.image);
      apply(box);
    },
    chart ? 'Update' : 'Insert',
    'mermaid',
  );
  const field = document.getElementById('steps'),
    preview = document.getElementById('diagramPreview'),
    status = document.getElementById('diagramStatus');
  const split = setupSplit(prefs);
  const styles = diagramStyles(field,preview,update);
  const lines = document.getElementById('diagramLines');
  const layer = document.getElementById('diagramHighlight');
  function syncScroll() {
    lines.scrollTop = field.scrollTop;
    layer.style.transform = 'translate(' + -field.scrollLeft + 'px,' + -field.scrollTop + 'px)';
  }
  field.onscroll = syncScroll;
  const download = document.getElementById('exportSVG');
  download.onclick = () => {
    if (rendered) saveSVG(send, rendered.image.src);
  };
  const minus = document.getElementById('zoomOut'), plus = document.getElementById('zoomIn'),
    fit = document.getElementById('zoomFit');
  let zoom = 100;
  function setZoom(value) {
    zoom = Math.min(300, Math.max(50, value));
    preview.style.setProperty('--zoom', zoom + '%');
    minus.disabled = zoom === 50;
    plus.disabled = zoom === 300;
    fit.textContent = zoom === 100 ? 'Fit' : zoom + '%';
    if (zoom <= 100) preview.scrollTo(0, 0);
  }
  minus.onclick = () => setZoom(zoom - 25);
  plus.onclick = () => setZoom(zoom + 25);
  fit.onclick = () => setZoom(100);
  const picker = document.getElementById('diagramTemplate');
  const direction = document.getElementById('diagramDirection');
  // Only edit the root declaration, leaving comments and subgraph directions intact.
  function flowHeader() {
    return /^\s*(?:---[ \t]*\n[\s\S]*?\n---\s*)?(?:%%[^\n]*\n\s*)*(?:flowchart|graph)\b(?:[ \t]+(TD|TB|BT|LR|RL)\b)?/i.exec(field.value);
  }
  direction.onchange = () => {
    const header = flowHeader();
    if (!header) return;
    const end = header[0].length;
    const old = header[1] || '';
    field.setRangeText((old ? '' : ' ') + direction.value, end - old.length, end, 'preserve');
    update(0);
  };
  const drafts = new Map(Object.entries(templates).map(([name, source]) =>
    [name, chart ? source : newDiagramSource(source)]));
  let active = chart ? 'Current diagram' : 'Flowchart';
  if (chart) {
    drafts.set(active, sourceOf(chart));
    picker.add(new Option(active, active));
  }
  for (const name of Object.keys(templates)) picker.add(new Option(name, name));
  field.value = drafts.get(active);
  picker.onchange = () => {
    drafts.set(active, field.value);
    active = picker.value;
    field.value = drafts.get(active);
    field.scrollTop = field.scrollLeft = 0;
    preview.replaceChildren();
    setZoom(100);
    update(0);
  };
  function update(delay) {
    const version = ++revision,
      source = field.value;
    const header = flowHeader();
    styles.sync(!!header);
    direction.parentElement.hidden = !header;
    const current = header?.[1]?.toUpperCase();
    direction.value = !current || current === 'TB' ? 'TD' : current;
    const count = source.split('\n').length;
    if (lines.dataset.count !== String(count)) {
      lines.dataset.count = count;
      lines.textContent = Array.from({length:count}, (_, i) => i + 1).join('\n');
    }
    paintMermaid(layer, source);
    syncScroll();
    clearTimeout(timer);
    download.disabled = ok.disabled = true;
    rendered = null;
    status.className = '';
    status.textContent = source.trim() ? 'Rendering…' : 'Enter Mermaid source to preview.';
    if (!source.trim()) {
      preview.replaceChildren();
      return;
    }
    timer = setTimeout(async () => {
      try {
        const svg = await renderDiagram(source);
        if (version !== revision) return;
        const styled = styles.prepare(svg,!!header);
        if (!styled) return;
        const image = new Image();
        image.alt = 'Mermaid diagram';
        image.draggable = false;
        image.src = imageUrl(spaceGanttDates(styled));
        await image.decode();
        if (version !== revision) return;
        rendered = { source, image };
        preview.replaceChildren(image);
        styles.mount(image);
        status.className = 'ready';
        status.textContent = 'Rendered offline';
        download.disabled = ok.disabled = false;
      } catch (error) {
        if (version !== revision) return;
        preview.replaceChildren();
        status.className = 'invalid';
        status.textContent = String(error.message || error).slice(0, 500);
      }
    }, delay);
  }
  const themeObserver = watchTheme(() => update(0));
  field.oninput = () => update(250);
  modal.addEventListener(
    'close',
    () => {
      themeObserver.disconnect();
      styles.dispose();
      split.disconnect();
      clearTimeout(timer);
      revision++;
    },
    { once: true },
  );
  field.focus();
  update(0);
}
