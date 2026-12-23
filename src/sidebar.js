const $ = id => document.getElementById(id);

export function setupSidebar(standalone, save) {
  const rail = $('sidebar'), frame = $('sidebarFrame'), edge = $('sidebarEdge'), arrow = $('sidebarArrow');
  let width = null, drag;
  if (standalone) {
    rail.inert = true;
    return { restore() {}, show() {} };
  }

  function paint(visible, size) {
    if (size) frame.style.setProperty('--preferred', size + 'px');
    else frame.style.removeProperty('--preferred');
    rail.inert = !visible;
    frame.classList.toggle('collapsed', !visible);
    arrow.setAttribute('aria-expanded', String(visible));
    arrow.title = visible ? 'Hide sidebar' : 'Show sidebar';
    arrow.setAttribute('aria-label', arrow.title);
  }
  function restore(layout) {
    width = Number.isFinite(layout?.width) ? layout.width : null;
    paint(layout?.collapsed !== true, width);
    frame.hidden = edge.hidden = rail.hidden = false;
  }
  function show(visible) {
    frame.classList.add('animated');
    paint(visible, visible ? width : frame.offsetWidth);
    save({width, collapsed: !visible});
    window.dispatchEvent(new Event('resize'));
  }
  frame.addEventListener('transitionend', e => {
    if (e.target === frame) window.dispatchEvent(new Event('resize'));
  });
  arrow.onclick = () => show(rail.inert);
  edge.ondblclick = e => {
    if (e.target === edge) show(rail.inert);
  };
  edge.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary || e.target !== edge) return;
    e.preventDefault();
    edge.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, start: frame.offsetWidth, visible: !rail.inert };
  };
  edge.onpointermove = e => {
    if (!drag || !edge.hasPointerCapture(e.pointerId)) return;
    const delta = e.clientX - drag.x;
    if (drag.size == null && Math.abs(delta) < 4) return;
    frame.classList.remove('animated');
    edge.classList.add('dragging');
    drag.size = Math.round(drag.start + delta);
    paint(true, Math.max(160, drag.size));
  };
  edge.onpointerup = e => {
    if (!drag || !edge.hasPointerCapture(e.pointerId)) return;
    const size = drag.size;
    drag = null;
    edge.classList.remove('dragging');
    if (size == null) return;
    if (size >= 160) width = frame.offsetWidth;
    show(size >= 160);
  };
  edge.onlostpointercapture = () => {
    if (!drag) return;
    paint(drag.visible, width);
    drag = null;
    edge.classList.remove('dragging');
  };
  return { restore, show };
}
