const $ = id => document.getElementById(id);
const palettes = {
  color: ['#242942','#b42330','#b45309','#897013','#168053','#1764ba','#823db1',
          '#667085','#e35371','#df7023','#b39731','#138273','#497ae0','#af479f'],
  highlightColor: ['#e5e7eb','#ffd7dd','#ffe3c5','#fff1ad','#ccf3dc','#d6e9ff','#eadcff',
                   '#c5ccd6','#ffa9b8','#ffc28c','#ffe185','#91e5bd','#a6cdff','#d2afff'],
};

export function setupTextTools({edit, prefs, cmd, applySize, insert, syncSelection, getRange, inlineCode}) {
  const panel = $('stylePanel');
  let trigger, brush;
  function close() {
    if (!trigger) return;
    trigger.setAttribute('aria-expanded','false');
    panel.hidden = true;
    trigger = null;
  }
  function open(button, render) {
    const same = trigger === button;
    close();
    if (same) return;
    syncSelection();
    trigger = button;
    button.setAttribute('aria-expanded','true');
    panel.replaceChildren();
    render();
    panel.hidden = false;
    const anchor = $('bar').hidden && !button.closest('#selectionTools') ? $('noteTop') :
      button.closest('#extraTools') && $('moreTools').getAttribute('aria-expanded') !== 'true' ? $('moreTools') : button;
    const rect = anchor.getBoundingClientRect();
    panel.style.left = Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(rect.bottom + 6, innerHeight - panel.offsetHeight - 8)) + 'px';
    panel.scrollTop = 0;
    if (document.activeElement === button) panel.querySelector('button')?.focus();
  }
  function group(name) {
    const div = document.createElement('div');
    div.className = name;
    panel.append(div);
    return div;
  }
  function action(parent, title, run, text = title) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = title === 'Clear formatting' ? title + (window.nevernoteWindows ? ' (Ctrl+Shift+\\)' : ' (⌘⇧\\)') : title;
    button.setAttribute('aria-label', title);
    button.textContent = text;
    button.onclick = () => { close(); run(); };
    parent.append(button);
    return button;
  }
  function icon(button, path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    const line = document.createElementNS(svg.namespaceURI,'path');
    line.setAttribute('d',path);
    svg.append(line);
    button.prepend(svg);
  }
  panel.onmousedown = e => e.preventDefault();
  document.addEventListener('pointerdown', e => {
    if (!panel.contains(e.target) && !trigger?.contains(e.target)) close();
    if (brush && !edit.contains(e.target)) stopBrush();
  });
  document.addEventListener('focusin', e => {
    if (!panel.contains(e.target) && !trigger?.contains(e.target)) close();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (brush) stopBrush();
    if (!trigger) return;
    e.preventDefault();
    const restore = panel.contains(document.activeElement);
    close();
    if (restore) edit.focus();
  });
  window.addEventListener('resize',close);
  const bar = $('bar');
  let lastWidth = bar.clientWidth;
  new ResizeObserver(() => {
    if (bar.clientWidth !== lastWidth) close();
    lastWidth = bar.clientWidth;
  }).observe(bar);
  new MutationObserver(() => {
    if (bar.hidden) {
      close();
      if (brush) stopBrush();
    }
  }).observe(bar,{attributes:true,attributeFilter:['hidden']});

  const palettesByButton = new Map();
  for (const [key, colors] of Object.entries(palettes)) {
    const foreground = key === 'color';
    const button = $(foreground ? 'textInk' : 'backInk');
    const input = $(key);
    const command = foreground ? 'foreColor' : 'hiliteColor';
    function choose(value) {
      input.value = value;
      button.style.setProperty('--ink', value);
      cmd(command,value);
      prefs.rememberColor(key,value);
    }
    input.onchange = () => choose(input.value);
    const renderPalette = () => {
      function row(title, values) {
        group('paletteTitle').textContent = title;
        const grid = group('colorGrid');
        for (const value of values) {
          const swatch = action(grid,value,() => choose(value),'');
          swatch.style.setProperty('--swatch',value);
          swatch.setAttribute('aria-pressed', String(button.style.getPropertyValue('--ink').trim() === value));
        }
      }
      row(button.title,colors);
      const recent = prefs.recentColors[key];
      if (recent?.length) row('Recent',recent);
      action(panel, foreground ? 'Default text color' : 'Clear background', () => {
        const value = foreground ? getComputedStyle(edit).color : 'transparent';
        button.style.setProperty('--ink',value);
        cmd(command,value);
      });
      action(panel,'Custom color…',() => input.click());
    };
    palettesByButton.set(button,renderPalette);
    button.onclick = () => open(button, renderPalette);
  }

  function stopBrush() {
    brush = null;
    edit.classList.remove('paintFormat');
    $('textTools').removeAttribute('aria-pressed');
  }
  function copyStyle() {
    const node = getRange()?.startContainer;
    if (!node) return;
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    const css = getComputedStyle(el);
    brush = {size:parseFloat(css.fontSize),color:css.color,background:'transparent',
      commands:['bold','italic','underline','strikeThrough'].filter(c => document.queryCommandState(c))};
    for (let p = el; p && p !== edit; p = p.parentElement) {
      const bg = getComputedStyle(p).backgroundColor;
      if (bg !== 'rgba(0, 0, 0, 0)') { brush.background = bg; break; }
    }
    edit.classList.add('paintFormat');
    $('textTools').setAttribute('aria-pressed','true');
  }
  edit.addEventListener('pointerup', () => {
    const selection = getSelection();
    if (!brush || selection.isCollapsed || !edit.contains(selection.anchorNode) ||
        !edit.contains(selection.focusNode)) return;
    syncSelection();
    const style = brush;
    stopBrush();
    cmd('removeFormat');
    applySize(style.size);
    cmd('foreColor',style.color);
    cmd('hiliteColor',style.background);
    for (const c of style.commands) if (!document.queryCommandState(c)) cmd(c);
  });
  function emojiPicker() {
    group('paletteTitle').textContent = 'Emoji';
    const grid = group('emojiGrid');
    for (const emoji of '😀 🙂 😅 😍 🤔 😎 👍 👏 🙌 🤝 💪 ❤️ ✅ ❌ ⚠️ ❓ 💡 🎯 📌 📅 📚 🔥 🚀 🎉'.split(' ')) {
      action(grid,emoji,() => cmd('insertText',emoji));
    }
  }
  $('inlineCode').onclick = inlineCode;
  $('textTools').onclick = () => open($('textTools'), () => {
    const row = group('styleRow');
    for (const [title,c,path] of [
      ['Align left','justifyLeft','M3 5h18M3 10h11M3 15h18M3 20h11'],
      ['Center','justifyCenter','M3 5h18M7 10h10M3 15h18M7 20h10'],
      ['Align right','justifyRight','M3 5h18M10 10h11M3 15h18M10 20h11'],
      ['Decrease indent','outdent','M3 5h18M11 10h10M11 15h10M3 20h18M7 9l-4 3 4 3'],
      ['Increase indent','indent','M3 5h18M11 10h10M11 15h10M3 20h18M3 9l4 3-4 3'],
    ]) {
      const button = action(row,title,() => cmd(c),'');
      icon(button,path);
      if (c.startsWith('justify')) button.setAttribute('aria-pressed',String(document.queryCommandState(c)));
    }
    const scripts = group('styleRow');
    for (const [title, text] of [['Superscript','x²'],['Subscript','x₂']]) {
      const c = title.toLowerCase();
      action(scripts,title,() => cmd(c),text).setAttribute('aria-pressed',String(document.queryCommandState(c)));
    }
    icon(action(panel,'Clear formatting',() => cmd('removeFormat')),'M4 5h15M12 5 8 19m6-4 6 6m0-6-6 6');
    const painter = action(panel,'Format painter',copyStyle);
    painter.title = 'Copy formatting, then select text to apply it. Esc to cancel.';
    icon(painter,'M3 4h14v6H3zM17 7h4v7h-9v7');
    icon(action(panel,'Block quote',() => cmd('formatBlock','blockquote')),'M4 6v12M9 8h12M9 12h9M9 16h12');
    icon(action(panel,'Horizontal rule',() => insert('<hr>')),'M3 12h18');
    icon(action(panel,'Emoji',() => open($('textTools'),emojiPicker)),'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9h.1M15 9h.1M8 14q4 5 8 0');
  });
  return (button, anchor) => open(anchor, palettesByButton.get(button));
}
