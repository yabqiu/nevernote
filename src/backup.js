const $ = (id) => document.getElementById(id);
export function setupBackup(send) {
  const dialog = $('backupDialog'), panel = $('backupPanel'),
    message = $('backupMessage');
  const fields = {
    enabled: 'Enabled',
    plaintext: 'Plain',
    frequency: 'Frequency',
    recent: 'Recent',
    weekly: 'Weekly',
    monthly: 'Monthly',
  };
  const controls = Object.entries(fields).map(([key, id]) => [key, $('backup' + id)]);
  const refresh = () => send('backupStatus');
  function refreshVisibleBackups() {
    if (dialog.open && !document.hidden) refresh();
  }
  window.openBackup = () => {
    if (document.body.inert || dialog.open || document.querySelector('dialog[open]:not(#preferences)')) return;
    dialog.showModal();
    dialog.scrollTop = 0;
    refresh();
  };
  $('closeBackup').onclick = () => dialog.close();
  window.addEventListener('focus', refreshVisibleBackups);
  document.addEventListener('visibilitychange', refreshVisibleBackups);
  for (const op of ['backupChoose', 'backupDefault', 'backupNow', 'backupOpen', 'backupReset']) {
    $(op).onclick = () => send(op);
  }
  function updateOptions() {
    $('backupWarning').hidden = !$('backupPlain').checked;
    $('backupFrequency').disabled = !$('backupEnabled').checked;
  }
  panel.onchange = () => {
    updateOptions();
    const policy = {};
    for (const [key, el] of controls) {
      if (!el.reportValidity()) return;
      policy[key] =
        el.type === 'checkbox' ? el.checked : el.type === 'number' ? el.valueAsNumber : el.value;
    }
    send('backupSettings', { policy });
  };
  function receive({ data, busy, error }) {
    if (data) {
      for (const [key, el] of controls) {
        if (el.type === 'checkbox') el.checked = data.policy[key];
        else el.value = data.policy[key];
      }
      $('backupFolder').textContent = data.folder;
      $('backupDefault').hidden = !data.custom;
      $('backupLast').textContent = data.last
        ? new Date(data.last).toLocaleString('en-US')
        : 'Never';
      $('backupSize').textContent = data.size
        ? data.size >= 1048576
          ? (data.size / 1048576).toFixed(1) + ' MB'
          : Math.ceil(data.size / 1024) + ' KB'
        : '—';
      $('backupCount').textContent = data.count;
    }
    for (const el of panel.querySelectorAll('input,button,select')) el.disabled = !!busy;
    if (!busy) updateOptions();
    $('backupNow').textContent = busy ? 'Backing up…' : 'Back Up Now';
    message.classList.toggle('error', !!error);
    message.textContent =
      error ||
      (busy
        ? 'Creating a database backup…'
        : data?.policy.enabled
          ? 'Automatic backups run while Nevernote is open and unlocked.'
          : 'Automatic backups are off.');
  }
  return { receive };
}
