let timer;
export function toast(message) {
  const status = document.getElementById('actionToast');
  clearTimeout(timer);
  status.textContent = message;
  status.hidden = false;
  timer = setTimeout(() => { status.hidden = true; }, 1600);
}
