export function setupMaximize(toolbar, id, name, onResize) {
  const modal = toolbar.closest('dialog');
  const button = document.createElement('button');
  button.id = id;
  button.type = 'button';
  button.className = 'expandEditor';
  button.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" aria-hidden="true"><path/></svg>';
  function update(full) {
    modal.classList.toggle('maximized', full);
    button.setAttribute('aria-pressed', String(full));
    button.title = full ? 'Restore ' + name + ' window' : 'Maximize ' + name;
    button.setAttribute('aria-label', button.title);
    button.querySelector('path').setAttribute('d', full
      ? 'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5'
      : 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5');
  }
  button.onclick = () => {
    update(!modal.classList.contains('maximized'));
    onResize?.();
  };
  update(false);
  toolbar.prepend(button);
  modal.addEventListener('close', () => modal.classList.remove('maximized'), {once:true});
}
