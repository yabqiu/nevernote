import mermaid from 'mermaid';

const sample = 'flowchart TD\n    A[Start] --> B[Review]\n    B --> C[Publish]';
let serial = 0;
mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  suppressErrorRendering: true,
  htmlLabels: false,
  theme: 'default',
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
  if (!chart) return sample;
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
    `<div id="diagramEditor">
      <label>Mermaid source<textarea id="steps" autocapitalize="off" autocorrect="off" spellcheck="false" wrap="off"></textarea></label>
      <div>Live preview<div id="diagramPreview"></div></div>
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
  field.value = sourceOf(chart);
  function update(delay) {
    const version = ++revision,
      source = field.value;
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
        image.src = imageUrl(svg);
        await image.decode();
        if (version !== revision) return;
        rendered = { source, image };
        preview.replaceChildren(image);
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
