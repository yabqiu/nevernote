import appIcon from '../assets/Nevernote.svg';

export function setupUpdates(send) {
  const $ = id => document.getElementById(id);
  const dialog = $('updatesDialog');
  $('closeUpdates').onclick = () => dialog.close();
  $('aboutIcon').src = appIcon;
  if (window.buildTime) {
    $('aboutBuild').hidden = false;
    $('aboutBuild').textContent = 'Built ' + window.buildTime;
  }
  window.openAbout = () => {
    if (dialog.open || document.querySelector('dialog[open]:not(#preferences, #vaultDialog.unlock)')) return;
    dialog.showModal();
  };
  // The Windows File menu requests an immediate check.
  window.checkForUpdates = () => {
    window.openAbout();
    if (dialog.open && !check.disabled) requestUpdate(check);
  };
  const check = $('checkUpdate'), download = $('downloadUpdate'), message = $('updateStatus');
  $('aboutVersion').textContent = window.appVersion || 'Unknown';
  let release;
  function requestUpdate(button) {
    check.disabled = download.disabled = true;
    if (button === check) download.hidden = true;
    message.classList.remove('error');
    message.textContent = button === check ? 'Checking GitHub…' : 'Downloading and verifying update…';
    send(button.id, button === check ? {} : {tag: release.tag, digest: release.digest});
  }
  check.onclick = () => requestUpdate(check);
  download.onclick = () => requestUpdate(download);
  function updateResult(data, error) {
    check.disabled = download.disabled = false;
    check.textContent = 'Check Again';
    if (!data?.cancelled) release = data;
    download.hidden = !release?.newer || !release?.digest || !!release.saved;
    check.classList.toggle('primary', download.hidden);
    message.classList.toggle('error', !!error);
    if (error) message.textContent = error;
    else if (release.saved) {
      const app = window.nevernoteWindows ? 'Nevernote.exe' : 'Nevernote.app';
      message.textContent = 'Verified ' + release.name + ' in ' + release.saved +
        '. Quit Nevernote, extract the ZIP, replace ' + app + ' and reopen it. Your notes are stored separately.';
    } else if (!release.newer) message.textContent = 'Nevernote is up to date. Latest stable version: ' + release.latest + '.';
    else message.textContent = 'Nevernote ' + release.latest + ' is available. ' +
      (release.digest ? 'Choose a folder to download the ZIP. Installation is manual.' : 'No verifiable package is available for this computer.');
  }
  return updateResult;
}
