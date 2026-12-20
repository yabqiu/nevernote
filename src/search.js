import { splitTags } from './tags.js';
// Work with the same plain text that is indexed in SQLite, never with the note HTML.
function highlight(parent, text, pattern, firstOnly = false) {
  let offset = 0,
    count = 0;
  for (const match of text.matchAll(pattern)) {
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    parent.append(text.slice(offset, match.index), mark);
    offset = match.index + match[0].length;
    count++;
    if (firstOnly) break;
  }
  parent.append(text.slice(offset));
  return count;
}

export function searchResult(note, keyword, open, active, tagOnly = false) {
  const tags = splitTags(note.tags || '').filter(tag =>
    tagOnly ? tag.toLowerCase() === keyword : tag.toLowerCase().includes(keyword),
  );
  const title = document.createElement('button');
  const name = document.createElement('b');
  title.append(name);
  title.onclick = open;
  if (tagOnly) {
    if (!tags.length) return null;
    const row = document.createElement('div');
    row.className = active ? 'tagMatch active' : 'tagMatch';
    name.textContent = note.title || 'Untitled';
    row.append(title);
    return row;
  }
  const pattern = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const result = document.createElement('section');
  result.className = 'result' + (active ? ' selected' : '');
  const heading = document.createElement('div');
  let hits = highlight(name, note.title || 'Untitled', pattern);
  const count = document.createElement('span');
  title.append(count);
  const snippets = document.createElement('div');
  snippets.className = 'snippets';
  const text = note.text;
  let first;
  for (const match of text.matchAll(pattern)) {
    first ??= match;
    hits++;
  }
  for (const tag of tags) hits += Array.from(tag.matchAll(pattern)).length;
  count.textContent = hits;
  count.title = hits === 1 ? '1 match' : hits + ' matches';
  if (first || tags.length) {
    const row = document.createElement('button');
    if (first) {
      let left = Math.max(0, first.index - 32);
      let right = Math.min(text.length, first.index + first[0].length + 40);
      if (left && /[\uDC00-\uDFFF]/.test(text[left])) left--;
      if (right < text.length && /[\uDC00-\uDFFF]/.test(text[right])) right++;
      if (left) row.append('…');
      highlight(row, text.slice(left, right), pattern, true);
      if (right < text.length) row.append('…');
    } else {
      row.append('Tag · ');
      highlight(row, tags[0], pattern, true);
    }
    row.onclick = open;
    snippets.append(row);
  }
  heading.append(title);
  if (snippets.childElementCount) {
    const toggle = document.createElement('button');
    toggle.className = 'toggleHits';
    toggle.setAttribute('aria-label', 'Toggle matches');
    toggle.setAttribute('aria-expanded', 'true');
    toggle.onclick = () => {
      snippets.hidden = !snippets.hidden;
      toggle.setAttribute('aria-expanded', String(!snippets.hidden));
    };
    heading.prepend(toggle);
  }
  result.append(heading, snippets);
  return result;
}
