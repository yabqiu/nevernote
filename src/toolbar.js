// Keep one set of controls so shortcuts, selection state and popovers stay in sync.
export function setupToolbar(bar) {
  const row = bar.parentElement;
  const groups = [...bar.querySelectorAll('.toolGroup')];
  const more = bar.querySelector('#moreTools');
  const extra = bar.querySelector('#extraTools');
  const isOpen = () => more.getAttribute('aria-expanded') === 'true';
  const close = () => { if (isOpen()) more.setAttribute('aria-expanded', 'false'); };
  let visible = groups.length;

  function fit() {
    if (!row.clientWidth) return;
    const css = getComputedStyle(bar);
    const gap = parseFloat(css.columnGap);
    const available = row.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    const widths = groups.map(group => group.getBoundingClientRect().width);
    let used = widths.reduce((sum, width) => sum + width, 0) + gap * (groups.length - 1);
    let count = groups.length;
    if (used > available) {
      more.hidden = false;
      used += gap + more.getBoundingClientRect().width;
      while (count && used > available) used -= widths[--count] + gap;
    }
    if (count === visible) return;
    close();
    // Move only groups that crossed the boundary during this resize.
    while (visible > count) extra.prepend(groups[--visible]);
    while (visible < count) bar.insertBefore(groups[visible++], more);
    more.hidden = count === groups.length;
  }

  more.onclick = e => {
    const open = !isOpen();
    more.setAttribute('aria-expanded', String(open));
    if (open) {
      extra.scrollTop = 0;
      if (e.detail === 0) extra.querySelector('button:enabled,select,input')?.focus();
    }
  };
  bar.addEventListener('focusout', e => {
    if (e.relatedTarget && !bar.contains(e.relatedTarget)) close();
  });
  document.addEventListener('pointerdown', e => {
    if (!extra.contains(e.target) && !more.contains(e.target)) close();
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !isOpen()) return;
    e.preventDefault();
    if (extra.contains(document.activeElement)) more.focus();
    close();
  });
  extra.addEventListener('click', e => {
    if (e.target.closest('button')) close();
  });
  extra.addEventListener('change', close);
  new MutationObserver(() => { if (bar.hidden) close(); }).observe(bar, {attributes:true,attributeFilter:['hidden']});
  const observer = new ResizeObserver(fit);
  observer.observe(row);
  for (const group of groups) observer.observe(group);
  fit();
}
