export function setupImagePreview() {
  const $ = id => document.getElementById(id);
  const dialog = $('imagePreview'), viewport = $('previewViewport'), image = $('previewImage');
  let scale, fit, drag, width, height;
  function zoom(next, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
    const ratio = Math.min(8, Math.max(Math.min(fit, .1), next));
    const anchorX = x - image.offsetLeft + viewport.scrollLeft;
    const anchorY = y - image.offsetTop + viewport.scrollTop;
    const factor = ratio / scale;
    scale = ratio;
    image.style.width = Math.round(width * scale) + 'px';
    image.style.height = Math.round(height * scale) + 'px';
    viewport.scrollLeft = image.offsetLeft + anchorX * factor - x;
    viewport.scrollTop = image.offsetTop + anchorY * factor - y;
    $('previewActual').textContent = Math.max(1, Math.round(scale * 100)) + '%';
    $('previewOut').disabled = scale <= Math.min(fit, .1);
    $('previewIn').disabled = scale >= 8;
    viewport.classList.toggle('pannable', image.width > viewport.clientWidth || image.height > viewport.clientHeight);
  }
  function resize() {
    const fitted = scale === fit;
    fit = Math.min(1, viewport.clientWidth / width, viewport.clientHeight / height);
    zoom(fitted ? fit : scale);
  }
  $('previewClose').onclick = () => dialog.close();
  $('previewFit').onclick = () => zoom(fit);
  $('previewActual').onclick = () => zoom(1);
  $('previewOut').onclick = () => zoom(scale / 1.25);
  $('previewIn').onclick = () => zoom(scale * 1.25);
  dialog.onkeydown = e => {
    if (!['+', '=', '-', '0'].includes(e.key)) return;
    e.preventDefault();
    zoom(e.key === '0' ? fit : e.key === '-' ? scale / 1.25 : scale * 1.25);
  };
  viewport.addEventListener('wheel', e => {
    e.preventDefault();
    const rect = viewport.getBoundingClientRect();
    zoom(scale * Math.exp(-Math.sign(e.deltaY) * .12), e.clientX - rect.left, e.clientY - rect.top);
  }, {passive:false});
  viewport.onpointerdown = e => {
    if (e.button !== 0 || !viewport.classList.contains('pannable')) return;
    viewport.setPointerCapture(e.pointerId);
    drag = {x:e.clientX + viewport.scrollLeft, y:e.clientY + viewport.scrollTop};
  };
  viewport.onpointermove = e => {
    if (!drag) return;
    viewport.scrollLeft = drag.x - e.clientX;
    viewport.scrollTop = drag.y - e.clientY;
  };
  viewport.onlostpointercapture = () => { drag = null; };
  dialog.onclick = e => { if (e.target === dialog) dialog.close(); };
  dialog.onclose = () => {
    window.removeEventListener('resize', resize);
    image.removeAttribute('src');
    image.removeAttribute('style');
    drag = null;
  };
  return source => {
    if (!source.naturalWidth || dialog.open) return;
    width = source.naturalWidth;
    height = source.naturalHeight;
    image.alt = source.alt;
    image.src = source.currentSrc || source.src;
    dialog.showModal();
    scale = fit = 1;
    resize();
    window.addEventListener('resize', resize);
  };
}
