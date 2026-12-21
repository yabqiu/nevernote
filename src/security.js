const $ = (id) => document.getElementById(id);
export function securityUI(send) {
  const dialog = $('vaultDialog'),
    form = $('vaultForm'),
    submit = $('vaultSubmit');
  let mode,
    encrypted = false,
    recovery = false;
  const actions = {
    vaultEnable: ['Encrypt this database', 'Encrypt'],
    vaultPassword: ['Change master password', 'Change password'],
    vaultUnlock: ['Unlock Nevernote', 'Unlock'],
    s3Restore: ['Restore encrypted notes', 'Restore'],
  };
  function layout() {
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
  function open(action, key = '') {
    mode = action;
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
    if (mode === 'vaultUnlock' || submit.disabled) e.preventDefault();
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
  let legacyKeyRegion;
  let dirty = false;
  function settings() {
    return {
      s3Path: $('s3Path').value.trim(),
      region: legacyKeyRegion,
      profile: $('s3Profile').value,
      auth: authMode.value,
      interval: $('syncInterval').value,
    };
  }
  function draft() {
    if (!dirty) return;
    send('s3Draft', settings());
    dirty = false;
  }
  function restoreFields(cfg) {
    $('s3Path').value = cfg.s3Path || '';
    legacyKeyRegion = cfg.region;
    $('s3Profile').value = cfg.profile ?? 'default';
    authMode.value = cfg.auth || 'profile';
    $('syncInterval').value = cfg.interval || '0';
    showAuth();
    dirty = false;
  }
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
  function showProgress({ stage, done, total }) {
    clearTimeout(hideTimer);
    s3Busy(true);
    const label = total ? stage + ' · ' + done + ' / ' + total + ' notes' : stage + '…';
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
    const summary =
      error ||
      'Uploaded ' +
        data.uploaded +
        ' · Downloaded ' +
        data.downloaded +
        (copies
          ? ' · ' + copies + ' conflict ' + (copies === 1 ? 'copy' : 'copies') + ' saved'
          : '');
    $('s3Result').textContent = summary;
    $('syncLabel').textContent = error ? 'Sync failed · ' + error : 'Synced · ' + summary;
    for (const id of ['syncToast', 's3Result']) $(id).toggleAttribute('data-error', !!error);
    $('syncToast').hidden = false;
    hideTimer = setTimeout(
      () => {
        $('syncToast').hidden = true;
      },
      error || copies ? 9000 : 2800,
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
  fields.oninput = () => {
    dirty = true;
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
      mode === 's3Restore' ? 'Restoring from S3… This can take several minutes.' : 'Working…';
    if (mode === 's3Restore') sync(mode, auth);
    else send(mode, auth);
  };
  return (op, data, error, status) => {
    if (op === 's3Progress') return showProgress(data);
    if (op === 's3Schedule') {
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
        restoreFields(data.config);
        if (data.reenter)
          $('s3Result').textContent = 'Enter your AWS keys again to save them with this database.';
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
              : 'Cleanup failed. Check delete permissions for ' + data.object,
          );
        }
        result.textContent = messages.join(' ');
        result.scrollIntoView({ block: 'nearest' });
        return;
      }
      const saved = op === 's3SaveKeys';
      authMode.value = saved ? 'vault' : 'keys';
      showAuth();
      result.textContent = saved ? 'Keys saved in an encrypted local file.' : 'Saved keys removed.';
      return;
    }
    if (status) {
      encrypted = status.encrypted;
      showAuth();
      $('plainDb').hidden = $('legacySync').hidden = encrypted;
      $('secureDb').hidden = !encrypted;
      $('syncVault').hidden = !encrypted;
      $('restoreVault').classList.toggle('primary', !encrypted);
      if (encrypted)
        $('s3Hint').textContent =
          'End-to-end encrypted S3 sync. Use a separate folder for each vault. Conflicting edits are saved as separate notes.';
      if (op === 's3Done' && !error && status.config?.auth === 'vault') {
        authMode.value = 'vault';
        showAuth();
      }
    }
    if (op === 'vaultStatus') return;
    if (op === 'vaultLocked') {
      open('vaultUnlock');
      $('vaultError').textContent = error;
      return;
    }
    if (op === 's3Done') {
      s3Busy(false);
      finishProgress(data, error);
      if (!dialog.open || mode !== 's3Restore') return;
    }
    busy(false);
    if (error) {
      $(dialog.open ? 'vaultError' : 'securityResult').textContent = error;
      return;
    }
    if (op === 'vaultPrepare') return open('vaultEnable', data.recovery);
    if (dialog.open) {
      form.reset();
      $('generatedKey').value = '';
      dialog.close();
    }
    if (op === 'vaultUnlock') send('load');
    if (op === 'vaultEnable')
      $('securityResult').textContent = 'Encrypted backup saved to ' + data.backup;
    if (op === 'vaultPassword')
      $('securityResult').textContent =
        'Password changed. Sync to update S3. Earlier backups still use their original passwords.';
  };
}
