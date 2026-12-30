let timer;
export function toast(message, failed = false) {
  if (failed) {
    const errors = document.getElementById('errorToasts');
    if (Array.from(errors.children).some(row => row.firstChild.textContent === message)) return;
    const row = document.createElement('div');
    const close = document.createElement('button');
    close.textContent = '×';
    close.setAttribute('aria-label', 'Dismiss error');
    close.onclick = () => row.remove();
    row.append(message, close);
    errors.append(row);
    return;
  }
  const status = document.getElementById('actionToast');
  clearTimeout(timer);
  status.textContent = message;
  status.hidden = false;
  timer = setTimeout(() => { status.hidden = true; }, 1600);
}

// Inline confirmations share the toast timeout policy. Never clear a later error.
export function confirmation(output, message, duration = 2800) {
  output.textContent = message;
  const content = output.firstChild;
  setTimeout(() => {
    if (output.firstChild === content) output.textContent = '';
  }, duration);
}
