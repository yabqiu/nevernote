import menus from './editor-menu.json';

const $ = id => document.getElementById(id);
export const presets = menus.Format.find(item => item?.[0] === 'size')[2];

export function setupEditorMenus(send, readState, run) {
  const windows = window.nevernoteWindows;
  const controls = [];
  let last = '', frame;
  if (windows) {
    for (const [title, entries] of Object.entries(menus)) {
      const control = document.createElement('select');
      control.id = 'win' + title;
      control.setAttribute('aria-label', title);
      control.add(new Option(title, ''));
      control.options[0].disabled = true;
      function populate(parent, items) {
        for (const entry of items) {
          if (entry === null) continue;
          const [key, label, shortcut] = typeof entry === 'number'
            ? ['size' + entry, entry + ' px'] : entry;
          if (Array.isArray(shortcut)) {
            const group = document.createElement('optgroup');
            group.label = label;
            parent.append(group);
            populate(group, shortcut);
          } else {
            const text = label + (key === 'fullscreen' ? '    F11' : shortcut ? '    Ctrl+' + shortcut : '');
            const option = new Option(text, key);
            parent.append(option);
            controls.push({ option, text });
          }
        }
      }
      populate(control, entries);
      control.value = '';
      control.onchange = () => {
        const key = control.value;
        control.value = '';
        if (key) run(key);
      };
      $('winSettings').before(control);
    }
    const windowsMenu = document.createElement('select');
    windowsMenu.id = 'winWindows';
    windowsMenu.setAttribute('aria-label', 'Windows');
    $('winHelp').before(windowsMenu);
    window.setWindowList = entries => {
      const heading = new Option('Windows', '');
      heading.disabled = true;
      windowsMenu.replaceChildren(heading);
      for (const [key, title] of entries) {
        const current = key === (window.standaloneNote ?? null);
        windowsMenu.add(new Option((current ? '✓ ' : '') + title, JSON.stringify(key)));
      }
      windowsMenu.value = '';
    };
    window.setWindowList([]);
    windowsMenu.onchange = () => {
      if (windowsMenu.value) send('activateWindow', {key: JSON.parse(windowsMenu.value)});
      windowsMenu.value = '';
    };
  }
  function update() {
    frame = null;
    const state = readState();
    const data = JSON.stringify(state);
    if (data === last) return;
    last = data;
    if (windows) {
      $('winFormat').disabled = $('winInsert').disabled = !state.editing;
      $('winSettings').disabled = !state.ready;
      for (const option of $('winFile').options) {
        if (['new', 'import', 'export', 'backup'].includes(option.value)) option.disabled = !state.ready;
      }
      $('winWindows').disabled = !state.ready;
      $('winView').disabled = !state.ready;
      // The modal unlock screen makes the regular Windows menu bar inert.
      const help = $('winHelp');
      if (state.unlocking && help.parentNode !== $('vaultDialog')) $('vaultDialog').append(help);
      if (!state.unlocking && help.parentNode !== $('winActions')) $('winSettings').before(help);
      help.disabled = !state.help;
      for (const { option, text } of controls) {
        const key = option.value;
        option.textContent = (state.checked.includes(key) ? '✓ ' : '') + text;
        option.disabled = key === 'find' ? !state.note :
          ['overview','sidebar','search'].includes(key) && !state.main;
      }
    } else if (window.nativeEditorMenu) send('editorMenuState', { state });
  }
  function schedule() {
    frame ??= requestAnimationFrame(update);
  }
  window.editorCommand = run;
  for (const name of ['selectionchange','focusin','focusout','input','keyup','click','close'])
    document.addEventListener(name, schedule, true);
  const observer = new MutationObserver(schedule);
  for (const node of [document.body, $('sidebar'), $('notePane'), ...document.querySelectorAll('dialog')])
    observer.observe(node, {attributes:true, attributeFilter:['hidden','open','inert']});
  update();
  return schedule;
}
