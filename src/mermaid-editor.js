import mermaid from 'mermaid';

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

export function diagramDialog(chart, dialog, apply) {
  let revision = 0,
    timer,
    rendered;
  const modal = document.getElementById('modal'),
    ok = document.getElementById('ok');
  dialog(
    chart ? 'Edit Mermaid diagram' : 'Mermaid diagram',
    `<div id="templatePicker">
      <label>Template <select id="diagramTemplate"></select></label>
      <label>Direction
        <select id="diagramDirection">
          <option value="TD">↓ Top to bottom</option>
          <option value="LR">→ Left to right</option>
          <option value="RL">← Right to left</option>
          <option value="BT">↑ Bottom to top</option>
        </select>
      </label>
    </div>
    <div id="diagramEditor">
      <section>
        <div class="diagramBar"><label for="steps">Mermaid source</label></div>
        <div id="diagramCode">
          <div id="diagramLines" aria-hidden="true"></div>
          <textarea id="steps" autocapitalize="off" autocorrect="off" spellcheck="false" wrap="off"></textarea>
        </div>
      </section>
      <section>
        <div class="diagramBar">Live preview
          <div id="diagramZoom">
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
  );
  const field = document.getElementById('steps'),
    preview = document.getElementById('diagramPreview'),
    status = document.getElementById('diagramStatus');
  const lines = document.getElementById('diagramLines');
  field.onscroll = () => { lines.scrollTop = field.scrollTop; };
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
  const drafts = new Map(Object.entries(templates));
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
    direction.parentElement.hidden = !header;
    const current = header?.[1]?.toUpperCase();
    direction.value = !current || current === 'TB' ? 'TD' : current;
    const count = source.split('\n').length;
    if (lines.dataset.count !== String(count)) {
      lines.dataset.count = count;
      lines.textContent = Array.from({length:count}, (_, i) => i + 1).join('\n');
      lines.scrollTop = field.scrollTop;
    }
    clearTimeout(timer);
    ok.disabled = true;
    rendered = null;
    status.className = '';
    status.textContent = source.trim() ? 'Rendering…' : 'Enter Mermaid source to preview.';
    if (!source.trim()) {
      preview.replaceChildren();
      return;
    }
    timer = setTimeout(async () => {
      try {
        const { svg } = await mermaid.render('nnDiagram' + ++serial, source);
        if (version !== revision) return;
        const image = new Image();
        image.alt = 'Mermaid diagram';
        image.draggable = false;
        image.src = imageUrl(spaceGanttDates(svg));
        await image.decode();
        if (version !== revision) return;
        rendered = { source, image };
        preview.replaceChildren(image);
        status.className = 'ready';
        status.textContent = 'Rendered offline';
        ok.disabled = false;
      } catch (error) {
        if (version !== revision) return;
        preview.replaceChildren();
        status.className = 'invalid';
        status.textContent = String(error.message || error).slice(0, 500);
      }
    }, delay);
  }
  field.oninput = () => update(250);
  modal.addEventListener(
    'close',
    () => {
      clearTimeout(timer);
      revision++;
    },
    { once: true },
  );
  field.focus();
  update(0);
}
