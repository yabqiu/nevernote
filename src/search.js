import { splitTags } from './tags.js';
// Work with the same plain text that is indexed in SQLite, never with the note HTML.
function highlight(parent, text, pattern, oncePerTerm = false) {
  let offset = 0,
    count = 0;
  const seen = new Set();
  for (const match of text.matchAll(pattern)) {
    if (oncePerTerm) {
      const key = match[0].toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    parent.append(text.slice(offset, match.index), mark);
    offset = match.index + match[0].length;
    count++;
  }
  parent.append(text.slice(offset));
  return count;
}

// The caller lowercases the query, just like the SQLite index.
export function parseSearch(query) {
  const tags = new Set(), words = new Set(), titles = new Set();
  for (const token of query.matchAll(/(?:^|\s+)(#|title:)?(?:"([^"]*)"?|(\S*))/g)) {
    const value = token[2] ?? token[3];
    if (!value) return null;
    (token[1] === '#' ? tags : token[1] ? titles : words).add(value);
  }
  function pattern(values) {
    if (!values.size) return null;
    return new RegExp([...values].sort((a,b) => b.length - a.length)
      .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu');
  }
  return {
    tags: [...tags], words: [...words], titles: [...titles],
    bodyPattern: pattern(words), titlePattern: pattern(new Set([...words, ...titles])),
  };
}

export function matchesTags(note, terms) {
  if (!terms.length) return true;
  const tags = splitTags(note.tags || '').map(tag => tag.toLowerCase());
  return terms.every(term => tags.includes(term));
}

export function searchResult(note, search, open, active) {
  const allTags = splitTags(note.tags || '');
  const pattern = search.bodyPattern;
  const tags = allTags.filter(tag => search.words.some(word => tag.toLowerCase().includes(word)));
  const title = document.createElement('button');
  const name = document.createElement('b');
  title.append(name);
  title.onclick = open;
  const result = document.createElement('section');
  result.className = 'result' + (active ? ' selected' : '');
  const heading = document.createElement('div');
  let hits = highlight(name, note.title || 'Untitled', search.titlePattern);
  const count = document.createElement('span');
  title.append(count);
  const snippets = document.createElement('div');
  snippets.className = 'snippets';
  const text = note.text || '';
  let first;
  if (pattern) for (const match of text.matchAll(pattern)) {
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
