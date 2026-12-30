import { confirmation, toast } from './feedback.js';
const $ = (id) => document.getElementById(id);
export function securityUI(send) {
  const dialog = $('vaultDialog'),
    form = $('vaultForm'),
    submit = $('vaultSubmit');
  let mode,
    encrypted = false,
    recovery = false;
  let lastSync, nextAt, pending, lastDestination, syncPhase = '';
  $('syncState').onclick = () => { window.openSettings(); $('syncTab').click(); };
  function renderStatus() {
    const button = $('syncState');
    const changed = lastDestination?.bucket && (
      (lastDestination.provider || 'aws') !== activeProvider ||
      (activeProvider === 'r2' && lastDestination.accountId !== $('r2Account').value.trim().toLowerCase()) ||
      $('s3Path').value.trim().replace(/\/+$/, '') !==
        ((activeProvider === 'r2' ? 'r2://' : 's3://') + lastDestination.bucket + '/' +
          (lastDestination.folder ?? 'nevernote/v1/')).replace(/\/+$/, '')
    );
    const state = syncPhase || (!encrypted ? 'local' : changed ? 'ready' : pending ? 'pending' : lastSync ? 'ok' : 'ready');
    const label = {local:'Local only', ready:'Not synced', pending:pending + ' pending',
      busy:'Syncing…', error:'Sync failed', ok:'Synced'}[state];
    button.dataset.state = state;
    button.querySelector('span').textContent = label;
    $('syncDescription').textContent = state === 'busy' ? $('syncLabel').textContent : label;
    const format = ms => new Date(ms).toLocaleString('en-US');
    $('lastSync').textContent = changed ? '—' : lastSync ? format(lastSync) : 'Never';
    $('nextSync').textContent = nextAt ? format(nextAt) : 'Off';
    $('pendingSync').textContent = encrypted && !changed ? pending ?? '—' : '—';
  }
  const actions = {
    vaultEnable: ['Encrypt this database', 'Encrypt'],
    vaultPassword: ['Change master password', 'Change password'],
    vaultUnlock: ['Unlock Nevernote', 'Unlock'],
    s3Restore: ['Restore encrypted notes', 'Restore'],
  };
  let shake;
  function clearUnlockError() {
    shake?.cancel();
    const field = form.querySelector('[aria-invalid="true"]');
    if (field) {
      field.removeAttribute('aria-invalid');
      $('vaultError').textContent = '';
    }
  }
  function showUnlockError() {
    const field = $(recovery ? 'vaultKey' : 'vaultOld');
    field.setAttribute('aria-invalid', 'true');
    field.focus();
    field.select();
    shake?.cancel();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      shake = form.animate(
        [0, -9, 8, -6, 4, -2, 0].map(x => ({transform: 'translateX(' + x + 'px)', easing: 'ease-in-out'})),
        {duration: 340},
      );
    }
  }
  $('vaultOld').addEventListener('input', clearUnlockError);
  $('vaultKey').addEventListener('input', clearUnlockError);
  function layout() {
    clearUnlockError();
    const setup = mode === 'vaultEnable';
    $('saveKey').hidden = !setup;
    $('oldRow').hidden = setup || recovery;
    $('keyRow').hidden = !recovery;
    $('useRecovery').hidden = setup;
    $('useRecovery').textContent = recovery ? 'Use master password' : 'Use recovery key';
    $('newRows').hidden = !(setup || recovery || mode === 'vaultPassword');
    $('vaultCancel').hidden = mode === 'vaultUnlock';
    $('vaultError').textContent = '';
  }
  function loadWorkspace() {
    busy(true);
    $('vaultError').textContent = 'Opening notes…';
    send('load');
  }
  function revealWorkspace() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      dialog.close();
      return;
    }
    dialog.classList.add('revealing');
    const finish = () => {
      clearTimeout(fallback);
      dialog.removeEventListener('animationend', onEnd);
      dialog.close();
      dialog.classList.remove('revealing');
    };
    const onEnd = event => {
      if (event.animationName === 'unlockFade' && event.target === dialog) finish();
    };
    dialog.addEventListener('animationend', onEnd);
    const fallback = setTimeout(finish, 500);
  }
  function open(action, key = '') {
    busy(false);
    mode = action;
    for (const field of form.querySelectorAll('input')) field.disabled = false;
    dialog.classList.toggle('unlock', action === 'vaultUnlock');
    $('restoreHint').hidden = action !== 's3Restore';
    recovery = false;
    form.reset();
    $('generatedKey').value = key;
    [$('vaultTitle').textContent, submit.textContent] = actions[action];
    layout();
    dialog.showModal();
    $(key ? 'vaultNew' : 'vaultOld').focus();
  }
  function busy(value) {
    submit.disabled = $('vaultCancel').disabled = $('useRecovery').disabled = value;
  }
  dialog.oncancel = (e) => {
    if (mode === 'vaultUnlock' || mode === 'openingWorkspace' || submit.disabled) e.preventDefault();
  };
  dialog.onclose = () => {
    form.reset();
    $('generatedKey').value = '';
  };
  $('vaultCancel').onclick = () => dialog.close();
  $('useRecovery').onclick = () => {
    recovery = !recovery;
    layout();
    $(recovery ? 'vaultKey' : 'vaultOld').focus();
  };
  $('enableVault').onclick = () => send('vaultPrepare');
  $('changeVault').onclick = () => open('vaultPassword');
  const fields = $('s3Fields'),
    authMode = $('s3Auth');
  const provider = $('syncProvider');
  let profiles = {}, activeProvider = 'aws';
  let legacyKeyRegion;
  let dirty = false;
  function settings() {
    return {
      s3Path: $('s3Path').value.trim(),
      provider: activeProvider,
      ...(activeProvider === 'r2'
        ? {accountId: $('r2Account').value.trim()}
        : {region: legacyKeyRegion, profile: $('s3Profile').value}),
      auth: authMode.value,
      interval: $('syncInterval').value,
    };
  }
  function draft() {
    if (!dirty) return;
    profiles[activeProvider] = settings();
    renderStatus();
    send('s3Draft', profiles[activeProvider]);
    dirty = false;
  }
  function restoreFields(cfg) {
    wipeKeys();
    const r2 = cfg.provider === 'r2';
    provider.value = activeProvider = r2 ? 'r2' : 'aws';
    $('r2AccountRow').hidden = !r2;
    $('r2Account').value = cfg.accountId || '';
    $('syncPathLabel').textContent = r2 ? 'R2 Path' : 'S3 Path';
    $('s3Path').placeholder = r2 ? 'r2://my-bucket/notes' : 's3://my-bucket/notes';
    $('restoreVault').textContent = r2 ? 'Restore from R2…' : 'Restore from S3…';
    const profile = authMode.querySelector('[value="profile"]');
    profile.hidden = profile.disabled = r2;
    $('s3Path').value = cfg.s3Path || '';
    legacyKeyRegion = cfg.region;
    $('s3Profile').value = cfg.profile ?? 'default';
    authMode.value = r2 && cfg.auth !== 'vault' ? 'keys' : cfg.auth || 'profile';
    $('syncInterval').value = cfg.interval || '0';
    renderStatus();
    showAuth();
    dirty = false;
  }
  provider.onchange = () => {
    const next = provider.value;
    profiles[activeProvider] = settings();
    restoreFields({ ...profiles[next], provider: next });
    dirty = true;
    draft();
  };
  function wipeKeys() {
    $('s3Access').value = $('s3Secret').value = '';
  }
  function showAuth() {
    $('syncSchedule').hidden = !encrypted;
    $('scheduleHint').hidden = $('syncInterval').value === '0';
    $('s3KeyRows').hidden = authMode.value !== 'keys';
    $('s3ProfileRow').hidden = authMode.value !== 'profile';
    $('s3ForgetKeys').hidden = authMode.value !== 'vault';
    $('s3SaveKeys').hidden = !encrypted;
    authMode.querySelector('[value="vault"]').disabled = !encrypted;
    $('s3KeyHint').textContent = encrypted
      ? 'Keys are encrypted on this device when you close Settings or sync.'
      : 'Keys are used for this session only. Enable encryption to save them.';
    if (authMode.value !== 'keys') wipeKeys();
  }
  authMode.onchange = showAuth;
  $('syncInterval').onchange = () => {
    dirty = true;
    showAuth();
    draft();
  };
  let hideTimer;
  const entries = $('syncEntries');
  const clock = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' });
  function logSync(message, failed = false) {
    $('syncLog').hidden = false;
    const follow = entries.scrollHeight - entries.scrollTop - entries.clientHeight < 12;
    const row = document.createElement('div');
    const time = document.createElement('time');
    time.textContent = clock.format(new Date());
    if (failed) row.setAttribute('data-error', '');
    row.append(time, message);
    entries.append(row);
    if (entries.childElementCount > 5000) entries.firstElementChild.remove();
    if (follow) entries.scrollTop = entries.scrollHeight;
  }
  $('syncLog').ontoggle = () => {
    if ($('syncLog').open) entries.scrollTop = entries.scrollHeight;
  };
  function deletionSummary({ deletionsSent = 0, deletionsReceived = 0 }) {
    if (!deletionsSent && !deletionsReceived) return '';
    return 'Deletions: ' + deletionsSent + ' sent, ' + deletionsReceived + ' received';
  }
  function showProgress(data) {
    const { stage, done, total } = data;
    if (data.start) entries.replaceChildren();
    if (!total || stage === 'Finalizing')
      logSync(stage);
    clearTimeout(hideTimer);
    s3Busy(true);
    const progress = total ? stage + ' · ' + done + ' / ' + total + (total === 1 ? ' note' : ' notes') : stage + '…';
    const label = [progress, deletionSummary(data)].filter(Boolean).join(' · ');
    $('s3Result').removeAttribute('data-error');
    $('syncToast').removeAttribute('data-error');
    $('syncLabel').textContent = $('s3Result').textContent = label;
    $('syncToast').hidden = false;
    for (const meter of [$('syncMeter'), $('s3Progress'), $('restoreProgress')]) {
      meter.hidden = false;
      if (total) {
        meter.max = total;
        meter.value = done;
      } else meter.removeAttribute('value');
    }
    if (dialog.open && mode === 's3Restore') {
      $('vaultError').setAttribute('data-busy', '');
      $('vaultError').textContent = label;
    }
  }
  function finishProgress(data, error) {
    clearTimeout(hideTimer);
    for (const id of ['syncMeter', 's3Progress', 'restoreProgress']) $(id).hidden = true;
    $('vaultError').removeAttribute('data-busy');
    const copies = data?.conflicts || 0;
    const deletions = data && deletionSummary(data);
    const summary = error || [
      data.uploaded || data.downloaded || !deletions
        ? 'Uploaded ' + data.uploaded + ' · Downloaded ' + data.downloaded
        : '',
      deletions,
      copies ? copies + ' conflict ' + (copies === 1 ? 'copy' : 'copies') + ' saved' : '',
    ].filter(Boolean).join(' · ');
    logSync(error ? 'Sync failed · ' + error : 'Completed · ' + summary, !!error);
    if (error) $('s3Result').textContent = summary;
    else confirmation($('s3Result'), summary, 6000);
    $('syncLabel').textContent = error ? 'Sync failed · ' + error : 'Synced · ' + summary;
    for (const id of ['syncToast', 's3Result']) $(id).toggleAttribute('data-error', !!error);
    $('syncToast').hidden = !!error;
    if (error) {
      toast($('syncLabel').textContent, true);
      return;
    }
    hideTimer = setTimeout(
      () => {
        $('syncToast').hidden = true;
      },
      copies ? 9000 : deletions ? 5000 : 2800,
    );
  }
  $('preferences').addEventListener('close', () => {
    draft();
    if (
      encrypted &&
      authMode.value === 'keys' &&
      $('s3Access').value.trim() &&
      $('s3Secret').value.trim() &&
      $('s3Path').value.trim()
    )
      sync('s3SaveKeys');
    wipeKeys();
  });
  fields.addEventListener('change', draft);
  fields.oninput = (event) => {
    if (event.target !== provider) dirty = true;
    $('s3Result').textContent = '';
  };
  function s3Busy(value) {
    fields.setAttribute('aria-busy', String(value));
    for (const control of fields.querySelectorAll('input,select,button')) control.disabled = value;
  }
  function sync(action, auth = {}) {
    if (dirty) draft();
    s3Busy(true);
    const syncing = action === 's3Sync' || action === 's3Restore';
    $('s3Result').removeAttribute('data-error');
    $('s3Result').textContent = syncing
      ? 'Syncing… Large libraries can take several minutes.'
      : 'Working…';
    const keys =
      authMode.value === 'keys'
        ? { accessKey: $('s3Access').value, secretKey: $('s3Secret').value }
        : {};
    send(action, {
      ...settings(),
      ...keys,
      ...auth,
    });
    if (syncing) wipeKeys();
  }
  $('s3Test').onclick = () => {
    sync('s3Test');
    $('s3Result').textContent = 'Testing folder access, write and readback…';
  };
  $('s3SaveKeys').onclick = () => sync('s3SaveKeys');
  $('s3ForgetKeys').onclick = () => sync('s3ForgetKeys');
  showAuth();
  $('syncVault').onclick = () => sync('s3Sync');
  $('restoreVault').onclick = () => open('s3Restore');
  form.onsubmit = (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    if (mode === 'openingWorkspace') return loadWorkspace();
    clearUnlockError();
    const setup = mode === 'vaultEnable',
      newPassword = $('vaultNew').value;
    const err = $('vaultError');
    if (
      !$('newRows').hidden &&
      (Array.from(newPassword).length < 12 || newPassword !== $('vaultRepeat').value)
    ) {
      err.textContent = 'Use at least 12 characters and make sure both passwords match.';
      return;
    }
    if (setup && !$('savedKey').checked) {
      err.textContent = 'Save your recovery key before continuing.';
      return;
    }
    const auth = {
      password: setup ? newPassword : recovery ? '' : $('vaultOld').value,
      recovery: setup ? $('generatedKey').value : recovery ? $('vaultKey').value.trim() : '',
      newPassword: $('newRows').hidden ? '' : newPassword,
    };
    if (!(recovery ? auth.recovery : auth.password)) {
      err.textContent = 'Enter your credentials.';
      return;
    }
    busy(true);
    err.textContent =
      mode === 's3Restore' ? 'Restoring encrypted notes… This can take several minutes.' : 'Working…';
    if (mode === 's3Restore') sync(mode, auth);
    else send(mode, auth);
  };
  return (op, data, error, status) => {
    if (op === 'load') {
      if (mode !== 'openingWorkspace' || !dialog.open) return;
      if (error) {
        $('vaultError').textContent = error;
        submit.textContent = 'Retry';
        submit.disabled = false;
      } else revealWorkspace();
      return;
    }
    if (op === 's3Status') {
      ({lastSync,pending} = data);
      return renderStatus();
    }
    if (op === 's3Log') {
      const title = data.title || (data.action === 'Downloading' ? 'Remote note' : 'Untitled');
      logSync(data.action + ' · ' + title + (data.id ? ' · ID ' + data.id : ''));
      return;
    }
    if (op === 's3Progress') {
      syncPhase = 'busy';
      showProgress(data);
      return renderStatus();
    }
    if (op === 's3Schedule') {
      nextAt = data.nextAt;
      renderStatus();
      $('scheduleHint').textContent = data.active
        ? 'Auto sync runs while Nevernote is open and unlocked.'
        : 'Run Sync now once with these settings to start auto sync.';
      return;
    }
    if (op === 's3Remembered') {
      authMode.value = 'vault';
      showAuth();
      return;
    }
    if (['s3State', 's3Draft'].includes(op)) {
      if (error) $('s3Result').textContent = error;
      else if (op === 's3State') {
        profiles = data.providers || {};
        restoreFields(data.config);
        if (data.reenter)
          $('s3Result').textContent = 'Enter your access keys again to save them with this database.';
      }
      return;
    }
    if (['s3Test', 's3SaveKeys', 's3ForgetKeys'].includes(op)) {
      s3Busy(false);
      const result = $('s3Result');
      if (error) {
        result.textContent = error;
        return;
      }
      if (op === 's3Test') {
        const messages = [
          data.listed ? 'List passed.' : 'List failed. Check ListBucket permission.',
        ];
        if (!data.written) messages.push('Write failed. Read not tested.', data.hint);
        else {
          messages.push(
            'Write passed.',
            data.read ? 'Read verified.' : 'Read verification failed. Check GetObject permission.',
          );
          messages.push(
            data.cleaned
              ? 'Test object removed.'
              : 'Test object not removed (' + (data.cleanupError || 'unknown error') + '). ' + data.object,
          );
        }
        const passed = data.listed && data.written && data.read && data.cleaned;
        result.toggleAttribute('data-error', !passed);
        if (passed) confirmation(result, messages.join(' '), 6000);
        else result.textContent = messages.join(' ');
        result.scrollIntoView({ block: 'nearest' });
        return;
      }
      const saved = op === 's3SaveKeys';
      authMode.value = saved ? 'vault' : 'keys';
      showAuth();
      confirmation(result, saved ? 'Keys saved in an encrypted local file.' : 'Saved keys removed.');
      return;
    }
    if (status) {
      encrypted = status.encrypted;
      lastDestination = status.config;
      renderStatus();
      showAuth();
      $('plainDb').hidden = $('legacySync').hidden = encrypted;
      $('secureDb').hidden = !encrypted;
      $('syncVault').hidden = !encrypted;
      $('restoreVault').classList.toggle('primary', !encrypted);
      if (encrypted)
        $('s3Hint').textContent =
          'End-to-end encrypted sync. Use a separate folder for each vault. Conflicting edits are saved as separate notes.';
      if (op === 's3Done' && !error && status.config?.auth === 'vault' &&
          (status.config.provider || 'aws') === activeProvider) {
        authMode.value = 'vault';
        showAuth();
      }
    }
    if (op === 'vaultStatus') return;
    if (op === 'vaultLocked') {
      entries.replaceChildren();
      $('syncLog').hidden = true;
      open('vaultUnlock');
      $('vaultError').textContent = error === 'Enter your master password.' ? '' : error;
      return;
    }
    if (op === 's3Done') {
      s3Busy(false);
      finishProgress(data, error);
      syncPhase = error ? 'error' : '';
      renderStatus();
      if (!dialog.open || mode !== 's3Restore') return;
    }
    busy(false);
    if (error) {
      $(dialog.open ? 'vaultError' : 'securityResult').textContent = error;
      if (dialog.open && op === 'vaultUnlock' && /^(wrong password|incorrect password|invalid recovery key)/i.test(error)) {
        showUnlockError();
      }
      return;
    }
    if (op === 'vaultPrepare') return open('vaultEnable', data.recovery);
    if (dialog.open) {
      form.reset();
      $('generatedKey').value = '';
      if (op === 'vaultUnlock') {
        // Keep the modal over the workspace until its first render is ready.
        clearUnlockError();
        mode = 'openingWorkspace';
        for (const field of form.querySelectorAll('input')) field.disabled = true;
        return loadWorkspace();
      }
      dialog.close();
    }
    if (op === 'vaultEnable')
      $('securityResult').textContent = 'Encrypted backup saved to ' + data.backup;
    if (op === 'vaultPassword')
      $('securityResult').textContent =
        'Password changed. Sync to update remote storage. Earlier backups still use their original passwords.';
  };
}
