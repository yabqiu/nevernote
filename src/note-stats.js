const format = n => n.toLocaleString('en-US');
const count = (n, unit) => format(n) + ' ' + unit + (n === 1 ? '' : 's');

export function noteStats(edit, output) {
  let text = '', timer, frame;
  const segmenter = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, {granularity:'word'}) : null;
  function display() {
    frame = 0;
    if (output.hidden) return;
    const selection = getSelection();
    const selected = !selection.isCollapsed && edit.contains(selection.anchorNode) &&
      edit.contains(selection.focusNode) && selection.toString();
    output.textContent = selected
      ? count(Array.from(selected).length, 'character') + ' selected' : text;
  }
  document.addEventListener('selectionchange', () => {
    if (!frame && !output.hidden) frame = requestAnimationFrame(display);
  });
  return (body, immediate = false) => {
    clearTimeout(timer);
    output.hidden = !document.getElementById('showStats').checked;
    if (output.hidden) return;
    function update() {
      const clean = body.trim();
      let words = 0;
      if (segmenter) {
        for (const part of segmenter.segment(clean)) if (part.isWordLike) words++;
      } else words = clean.match(/\p{Script=Han}|[\p{L}\p{N}]+/gu)?.length || 0;
      const minutes = Math.ceil(words / 200);
      text = count(words, 'word') + (words ? ' · ' + minutes + ' min' : '');
      output.title = [count(words,'word'), count(Array.from(clean).length,'character'),
        count(edit.querySelectorAll('p,li,h1,h2,h3,blockquote,pre,div:not([data-flow])').length || (clean ? 1 : 0),'paragraph'),
        count(edit.querySelectorAll('img').length,'image'), 'Estimated at 200 words per minute'].join('\n');
      display();
    }
    if (immediate && body.length < 5000) update();
    else {
      if (immediate) output.textContent = text = '';
      timer = setTimeout(update, immediate ? 80 : 350);
    }
  };
}
