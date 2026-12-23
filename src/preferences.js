const $ = (id) => document.getElementById(id);
const defaults = {
  theme: 'indigo',
  sortNotes: 'recent',
  showPreview: true,
  showDate: true,
  defaultImportTags: 'Evernote',
  editorFont: 'system-ui',
  editorSize: '17',
  editorSpacing: '1.75',
};

export function preferences(send, render, sync, restoreSidebar) {
  let sidebar, mermaidLayout;
  const panel = $('preferences'),
    status = $('prefStatus');
  const sort = $('sortNotes'), listSort = $('listSort');
  listSort.append(...Array.from(sort.options, (option) => option.cloneNode(true)));
  listSort.onchange = () => {
    sort.value = listSort.value;
    save();
  };
  let importTags = defaults.defaultImportTags;
  let themeTimer;
  function applyTheme(theme) {
    const root = document.documentElement;
    if (root.dataset.theme === theme) return;
    if (root.dataset.theme && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      root.classList.add('switchingTheme');
      clearTimeout(themeTimer);
      themeTimer = setTimeout(() => root.classList.remove('switchingTheme'), 250);
    }
    root.dataset.theme = theme;
  }
  function apply(values) {
    for (const [id, fallback] of Object.entries(defaults)) {
      const el = $(id),
        value = values?.[id];
      if (id === 'theme') {
        const choice = Array.from(el.elements).find(input => input.value === value) || el.elements[0];
        choice.checked = true;
        applyTheme(choice.value);
      } else if (el.type === 'checkbox') el.checked = typeof value === 'boolean' ? value : fallback;
      else if (el.type === 'text') el.value = typeof value === 'string' ? value : fallback;
      else el.value = Array.from(el.options).some((o) => o.value === value) ? value : fallback;
    }
    importTags = $('defaultImportTags').value;
    listSort.value = sort.value;
    document.body.classList.toggle('hidePreview', !$('showPreview').checked);
    document.body.classList.toggle('hideDate', !$('showDate').checked);
    const css = $('edit').style;
    css.setProperty('--editor-font', $('editorFont').value);
    previewSize();
    css.setProperty('--editor-spacing', $('editorSpacing').value);
    render();
  }
  function values() {
    const prefs = {sidebar, mermaidLayout};
    for (const id of Object.keys(defaults)) {
      const el = $(id);
      if (id === 'theme') prefs.theme = el.querySelector(':checked').value;
      else prefs[id] = el.type === 'checkbox' ? el.checked : el.value;
    }
    return prefs;
  }
  function save() {
    const prefs = values();
    apply(prefs);
    status.textContent = 'Saving…';
    send('setPreferences', { prefs });
  }
  const tabs = setupTabs('prefTabs', 'prefContent');
  setupTabs('guideTabs', 'guideContent');
  $('guideClose').onclick = () => $('documentation').close();
  window.openSettings = () => {
    if (document.body.inert || document.querySelector('dialog[open]')) return;
    $('blocks').hidden = true;
    panel.showModal();
    if ($('s3Fields').getAttribute('aria-busy') !== 'true') send('s3Refresh');
    tabs.find(tab => tab.tabIndex === 0).focus();
  };
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || (window.nevernoteWindows && e.ctrlKey)) && e.key === ',') {
      e.preventDefault();
      window.openSettings();
    }
  });
  function previewSize() {
    const size = $('editorSize').value;
    $('edit').style.setProperty('--editor-size', size + 'px');
    if (!getSelection().anchorNode || !$('edit').contains(getSelection().anchorNode)) {
      $('size').value = size;
    }
  }
  panel.onchange = e => { if (!e.target.closest('#securityPanel,#syncPanel')) save(); };
  panel.addEventListener('close', () => {
    if ($('defaultImportTags').value !== importTags) save();
  });
  $('prefClose').onclick = () => panel.close();
  $('prefReset').onclick = () => {
    apply(defaults);
    save();
  };
  $('sync').onclick = sync;
  return {
    get mermaidLayout() { return mermaidLayout; },
    saveMermaidLayout(layout) {
      mermaidLayout = layout;
      send('setPreferences', { prefs: values() });
    },
    saveSidebar(layout) {
      sidebar = layout;
      send('setPreferences', { prefs: values() });
    },
    get defaultImportTags() { return importTags; },
    receive(op, data, error) {
      if (error) {
        status.textContent = 'Settings error: ' + error;
        return;
      }
      if (op === 'preferences') {
        sidebar = data?.sidebar;
        mermaidLayout = data?.mermaidLayout;
        restoreSidebar(sidebar);
        apply(data);
      }
      else status.textContent = 'Saved locally';
    },
  };
}

function setupTabs(tabList, content) {
  const tabs = Array.from($(tabList).children);
  function activate(tab) {
    for (const item of tabs) {
      item.tabIndex = item === tab ? 0 : -1;
      item.setAttribute('aria-selected', String(item === tab));
      $(item.getAttribute('aria-controls')).hidden = item !== tab;
    }
    $(content).scrollTop = 0;
    tab.focus();
  }
  tabs.forEach((tab, index) => {
    tab.onclick = () => activate(tab);
    tab.onkeydown = e => {
      const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      activate(tabs[(next + tabs.length) % tabs.length]);
    };
  });
  return tabs;
}
