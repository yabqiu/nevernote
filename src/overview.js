import { splitTags, unique } from './tags.js';

const number = new Intl.NumberFormat('en-US');
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export function overview(entries, openNote, filterTag) {
  const counts = new Map();
  let untagged = 0;
  for (const { tags } of entries) {
    const labels = unique(splitTags(tags || ''));
    if (!labels.length) untagged++;
    for (const label of labels) {
      const key = label.toLowerCase();
      if (!counts.has(key)) counts.set(key, { label, count: 0 });
      counts.get(key).count++;
    }
  }
  const $ = id => document.getElementById(id);
  $('totalNotes').textContent = number.format(entries.length);
  $('totalTags').textContent = number.format(counts.size);
  $('untaggedNotes').textContent = number.format(untagged);
  $('emptyOverview').hidden = !!entries.length;
  $('overviewLists').hidden = !entries.length;

  function row(title, detail, action) {
    const button = document.createElement('button');
    const name = document.createElement('span');
    const value = document.createElement('small');
    name.textContent = title;
    name.title = title;
    value.textContent = detail;
    button.append(name, value);
    button.onclick = action;
    return button;
  }
  const top = [...counts.values()].sort((a,b) => b.count - a.count || a.label.localeCompare(b.label));
  $('topTags').textContent = top.length ? '' : 'No tags yet.';
  for (const {label, count} of top.slice(0, 6)) {
    const button = row('#' + label, number.format(count), () => filterTag(label));
    button.style.setProperty('--share', (100 * count / top[0].count) + '%');
    $('topTags').append(button);
  }
  $('recentNotes').replaceChildren();
  entries.sort((a,b) => (b.date ?? -Infinity) - (a.date ?? -Infinity));
  for (const note of entries.slice(0, 6)) {
    $('recentNotes').append(row(note.title || 'Untitled',
      Number.isFinite(note.date) ? date.format(note.date) : 'Unknown', () => openNote(note.key)));
  }
}
