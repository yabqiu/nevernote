export const splitTags = (value) =>
  value
    .split(/[,，\n]/)
    .map((t) => t.trim())
    .filter(Boolean);
export function unique(values) {
  const seen = new Set();
  return values.filter((t) => {
    const key = t.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function createTags(existing, save, search) {
  const input = document.getElementById('tags'),
    chips = document.getElementById('chips'),
    list = document.getElementById('suggestions');
  const picker = document.getElementById('pickTag');
  let items = [];
  function draw() {
    chips.replaceChildren();
    input.parentElement.hidden = !items.length && document.activeElement !== input;
    items.forEach((tag, i) => {
      const chip = document.createElement('span');
      const label = document.createElement('button');
      label.textContent = tag;
      label.title = 'Search for ' + tagQuery(tag);
      label.onclick = () => search(tag);
      const clear = document.createElement('button');
      clear.textContent = '×';
      clear.className = 'removeTag';
      clear.setAttribute('aria-label', 'Remove tag ' + tag);
      clear.onclick = () => remove(i);
      chip.onmousedown = (e) => e.preventDefault();
      chip.append(label, clear);
      chips.append(chip);
    });
  }
  function remove(i) {
    items.splice(i, 1);
    draw();
    save();
    input.parentElement.hidden = false;
    input.focus();
    suggest();
  }
  function commit(value) {
    const next = unique([...items, ...splitTags(value)]);
    input.value = '';
    close();
    if (next.length === items.length) return;
    items = next;
    draw();
    chips.scrollLeft = chips.scrollWidth;
    save();
  }
  const { close, suggest, navigate, selected } = tagOptions(
    input,
    list,
    existing,
    commit,
    () => items,
  );
  picker.onmousedown = (e) => e.preventDefault();
  picker.onclick = () => {
    if (!list.hidden) {
      close();
      return;
    }
    input.parentElement.hidden = false;
    input.focus();
    suggest();
  };
  input.onclick = () => {
    if (list.hidden) suggest();
  };
  input.onfocus = suggest;
  input.onblur = () => {
    commit(input.value);
    input.parentElement.hidden = !items.length;
  };
  input.oninput = (e) => {
    if (!e.isComposing) suggest();
  };
  input.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      input.value = '';
      close();
      input.blur();
      return;
    }
    if (e.key === 'Backspace' && !input.value && items.length) {
      e.preventDefault();
      remove(items.length - 1);
      return;
    }
    navigate(e);
    if (['Enter', ',', '，'].includes(e.key)) {
      e.preventDefault();
      commit(selected() ?? input.value);
    }
  };
  return {
    reset(value) {
      items = unique(splitTags(value));
      input.value = '';
      close();
      draw();
    },
    value() {
      return items.join(', ');
    },
  };
}

function tagOptions(input, list, existing, commit, excluded, search = false) {
  let options = [],
    index = -1;
  function close() {
    list.replaceChildren();
    options = [];
    index = -1;
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  function suggest() {
    close();
    const raw = input.value.trim().toLowerCase();
    const token = search && trailingTag(input.value);
    if (search && !token) return;
    const q = search ? token[1].toLowerCase() : raw;
    const used = new Set(excluded().map((t) => t.toLowerCase()));
    const counts = new Map();
    for (const value of existing()) {
      for (const tag of unique(splitTags(value || ''))) {
        const key = tag.toLowerCase();
        if (used.has(key) || !key.includes(q)) continue;
        if (!counts.has(key)) counts.set(key, { tag, count: 0 });
        counts.get(key).count++;
      }
    }
    const ranked = [...counts.values()].sort((a, b) => {
      const rank = ({ tag }) =>
        tag.toLowerCase() === q ? 0 : tag.toLowerCase().startsWith(q) ? 1 : 2;
      return (search && rank(a) - rank(b)) || b.count - a.count || a.tag.localeCompare(b.tag);
    });
    if (search && ranked.length === 1 && ranked[0].tag.toLowerCase() === q) return;
    options = ranked.map((item) => item.tag);
    if (!options.length) return;
    options.forEach((tag, i) => {
      const option = document.createElement('button');
      const name = document.createElement('span');
      name.textContent = tag;
      option.append(name, String(ranked[i].count));
      option.tabIndex = -1;
      option.id = list.id + '-option-' + i;
      option.setAttribute('role', 'option');
      option.onmousedown = (e) => e.preventDefault();
      option.onclick = () => commit(tag);
      list.append(option);
    });
    list.hidden = false;
    list.scrollTop = 0;
    input.setAttribute('aria-expanded', 'true');
  }
  function navigate(e) {
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && options.length) {
      e.preventDefault();
      index =
        e.key === 'ArrowDown'
          ? (index + 1) % options.length
          : index < 0
            ? options.length - 1
            : (index + options.length - 1) % options.length;
      Array.from(list.children).forEach((o, i) =>
        o.setAttribute('aria-selected', String(i === index)),
      );
      list.children[index].scrollIntoView({ block: 'nearest' });
      input.setAttribute('aria-activedescendant', list.children[index].id);
    }
  }
  return {
    close,
    suggest,
    navigate,
    selected: () => options[index] ?? (search ? options[0] : undefined),
  };
}

export function tagQuery(tag) {
  return /\s/.test(tag) ? '#"' + tag + '"' : '#' + tag;
}

function trailingTag(value) {
  return /(?:^|\s)#([^\s"]*)$/.exec(value);
}

export function searchTags(existing, render) {
  const input = document.getElementById('search');
  const list = document.getElementById('searchTags');
  function choose(tag) {
    const token = trailingTag(input.value);
    if (!token) return;
    input.value = input.value.slice(0, -token[1].length - 1) + tagQuery(tag);
    close();
    render();
  }
  const { close, suggest, navigate, selected } = tagOptions(
    input,
    list,
    existing,
    choose,
    () => [],
    true,
  );
  document.getElementById('clearSearch').onclick = () => {
    input.value = '';
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  input.onfocus = suggest;
  input.onblur = close;
  input.oninput = (e) => {
    if (e.isComposing) return close();
    suggest();
    render();
  };
  input.oncompositionend = () => {
    suggest();
    render();
  };
  input.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (list.hidden && e.key === 'ArrowDown') suggest();
    if (list.hidden) return;
    navigate(e);
    if (e.key === 'Escape' || e.key === 'Enter') {
      e.preventDefault();
      if (e.key === 'Enter') choose(selected());
      else close();
    }
  };
}
