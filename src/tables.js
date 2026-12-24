// Each covered slot refers to the same cell, including across row/column spans.
function slots(table) {
  const grid = Array.from(table.rows, () => []);
  for (const [y, row] of Array.from(table.rows).entries()) {
    let x = 0;
    for (const cell of row.cells) {
      while (grid[y][x]) x++;
      const end = y + cell.rowSpan;
      if (end > grid.length || !cell.rowSpan || x + cell.colSpan > 500) return;
      for (let i = y; i < end; i++) for (let j = x; j < x + cell.colSpan; j++) grid[i][j] = cell;
      x += cell.colSpan;
    }
  }
  if (grid.length && grid.every((row) => row.length === grid[0].length && !row.includes(undefined)))
    return grid;
}

function blank(header) {
  const cell = document.createElement(header ? 'th' : 'td');
  cell.append(document.createElement('br'));
  return cell;
}

function rebuild(table, grid) {
  const seen = new Set();
  grid.forEach((line, y) => {
    const row = table.rows[y];
    row.replaceChildren();
    line.forEach((cell, x) => {
      if (seen.has(cell)) return;
      seen.add(cell);
      let w = 1,
        h = 1;
      while (line[x + w] === cell) w++;
      while (grid[y + h]?.[x] === cell) h++;
      if (w === 1) cell.removeAttribute('colspan');
      else cell.colSpan = w;
      if (h === 1) cell.removeAttribute('rowspan');
      else cell.rowSpan = h;
      row.append(cell);
    });
  });
}

function availableWidth(table) {
  const parent = table.parentElement;
  const css = getComputedStyle(parent);
  return Math.max(1, parent.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight));
}

// Use rendered cell boundaries so wrapped text and spans keep their current widths.
function tableDrag(edit, replace) {
  let drag;
  const hint = document.createElement('div');
  hint.id = 'tableResizeHint';
  hint.hidden = true;
  document.body.append(hint);
  function showWidth(e) {
    const { table, outer, group, widths, x, delta } = drag;
    const px = value => Math.round(value) + ' px';
    const column = (i, offset) => px(group.children[i].getBoundingClientRect().width || widths[i] + offset);
    hint.textContent = outer
      ? 'Table ' + px(table.getBoundingClientRect().width)
      : column(x - 1, delta) + '  │  ' + column(x, -delta);
    hint.hidden = false;
    const left = Math.min(e.clientX + 12, innerWidth - hint.offsetWidth - 8);
    const top = e.clientY - hint.offsetHeight - 12;
    hint.style.left = Math.max(8, left) + 'px';
    hint.style.top = (top < 8 ? e.clientY + 16 : top) + 'px';
  }
  function edge(e) {
    const cell = e.target.closest('td,th');
    if (!cell || e.pointerType === 'touch') return;
    const rect = cell.getBoundingClientRect();
    const left = Math.abs(e.clientX - rect.left) <= 5;
    if (!left && Math.abs(e.clientX - rect.right) > 5) return;
    const table = cell.closest('table');
    const x = left ? rect.left : rect.right;
    const bounds = table.getBoundingClientRect();
    if (x > bounds.left + 2) return { table, cell, left };
  }
  function cursor(on) {
    edit.classList.toggle('resizingColumns', on);
  }
  edit.addEventListener('pointerleave', () => { if (!drag) cursor(false); });
  edit.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0 || !e.isPrimary) return;
    const hit = edge(e);
    if (!hit) return;
    const { table, cell, left } = hit;
    const grid = slots(table);
    if (!grid) return;
    const y = cell.parentElement.rowIndex;
    const x = grid[y].indexOf(cell) + (left ? 0 : cell.colSpan);
    const n = grid[0].length;
    if (x <= 0 || x > n) return;
    const boundaries = [grid[0][0].getBoundingClientRect().left];
    for (let i = 1; i <= n; i++) {
      const row = grid.find(line => line[i - 1] !== line[i]);
      if (!row) continue;
      const end = row[i - 1].getBoundingClientRect().right;
      // A fully merged run has no visible internal dividers.
      const start = boundaries.length - 1;
      const step = (end - boundaries[start]) / (i - start);
      for (let j = start + 1; j <= i; j++) boundaries[j] = boundaries[start] + step * (j - start);
    }
    const widths = boundaries.slice(1).map((v, i) => v - boundaries[i]);
    const total = boundaries[n] - boundaries[0];
    const group = document.createElement('colgroup');
    for (let i = 0; i < n; i++) group.append(document.createElement('col'));
    const old = table.querySelector(':scope > colgroup');
    const layout = table.style.tableLayout;
    e.preventDefault();
    edit.setPointerCapture(e.pointerId);
    cursor(true);
    drag = {
      id: e.pointerId, table, x, y, widths, total, group, old, layout, start: e.clientX, delta: 0,
      outer: x === n, originalWidth: table.style.width,
      pixels: table.getBoundingClientRect().width, available: availableWidth(table),
    };
    showWidth(e);
  });
  edit.addEventListener('pointermove', (e) => {
    if (!drag) return cursor(!e.buttons && !!edge(e));
    if (drag.id !== e.pointerId) return;
    resize(e);
    showWidth(e);
  });
  function resize(e) {
    const { table, x, widths, total, group, old, start } = drag;
    const movement = e.clientX - start;
    let delta;
    if (drag.outer) {
      const { pixels, available, originalWidth } = drag;
      const absolute = originalWidth.endsWith('px');
      const min = Math.min(pixels, Math.max(40 * widths.length, absolute ? 0 : available * 0.2));
      const size = Math.max(min, Math.min(absolute ? Infinity : available, pixels + movement));
      delta = size - pixels;
      if (delta === drag.delta) return;
      table.style.width = !delta ? originalWidth : absolute
        ? Math.round(size) + 'px'
        : (size * 100 / available).toFixed(3) + '%';
    } else {
      const a = widths[x - 1], b = widths[x];
      delta = Math.max(Math.min(0, 40 - a), Math.min(Math.max(0, b - 40), movement));
    }
    if (delta === drag.delta) return;
    drag.delta = delta;
    if (drag.outer && group.parentNode) return;
    if (!group.parentNode) {
      if (old) old.replaceWith(group);
      else table.insertBefore(group, table.tHead || table.tBodies[0]);
      table.style.tableLayout = 'fixed';
    }
    widths.forEach((w, i) => {
      const size = drag.outer ? w : i === x - 1 ? w + delta : i === x ? w - delta : w;
      group.children[i].style.width = (size / total * 100) + '%';
    });
  }
  function finish(commit) {
    if (!drag) return;
    const { id, table, group, old, layout, x, y, delta, originalWidth } = drag;
    drag = null;
    hint.hidden = true;
    cursor(false);
    if (edit.hasPointerCapture(id)) edit.releasePointerCapture(id);
    if (!group.parentNode) return;
    const result = commit && delta && edit.contains(table) && table.cloneNode(true);
    // Restore the original before recording the whole drag as a single undo step.
    if (old) group.replaceWith(old);
    else group.remove();
    table.style.tableLayout = layout;
    table.style.width = originalWidth;
    if (result) replace(table, result, x - 1, y);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    edit.addEventListener(type, e => {
      if (drag?.id === e.pointerId) finish(type === 'pointerup');
    });
  }
  window.addEventListener('blur', () => finish(false));
  document.addEventListener('keydown', e => {
    if (drag && e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
}

export function tableTools(edit, dialog) {
  tableDrag(edit, replace);
  const tools = document.getElementById('tableTools');
  const trigger = document.getElementById('tableActions');
  const tableWidth = document.getElementById('tableWidth');
  const unit = document.getElementById('tableUnit');
  const amount = document.getElementById('tableValue');
  let active, preview;
  function setSize(value, mode) {
    unit.value = mode;
    for (const control of [tableWidth, amount]) {
      control.min = mode === 'px' ? 1 : 20;
      if (mode === 'px' && control === amount) control.removeAttribute('max');
      else control.max = mode === 'px' ? Math.max(2000, value) : 100;
      control.value = Math.round(value);
    }
    amount.value = tableWidth.value;
  }
  // Preview without modifying saved HTML or creating an undo step per pixel.
  function resetPreview() {
    preview?.cancel();
    preview = null;
  }
  tableWidth.oninput = () => {
    resetPreview();
    if (!active || !edit.contains(active)) return;
    amount.value = tableWidth.value;
    const size = tableWidth.value + unit.value;
    const frame = { width: size };
    preview = active.closest('table').animate([frame, frame], { duration: 1, fill: 'both' });
  };
  tableWidth.onblur = resetPreview;
  tableWidth.onpointercancel = resetPreview;
  function current() {
    const node = getSelection().anchorNode;
    const cell = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td,th');
    return cell && edit.contains(cell) ? cell : null;
  }
  function updateTrigger() {
    if (!tools.hidden) return;
    trigger.disabled = !current();
    trigger.title = trigger.disabled ? 'Place the cursor in a table to edit it' : 'Table actions';
  }
  document.addEventListener('selectionchange', updateTrigger);
  edit.addEventListener('focus', updateTrigger);
  trigger.onclick = event => {
    if (!tools.hidden) {
      closeMenu();
      if (edit.contains(active)) focus(active);
      return;
    }
    const cell = current();
    if (!cell) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu(cell, rect.left, rect.bottom + 6);
    trigger.setAttribute('aria-expanded', 'true');
  };
  function closeMenu() {
    trigger.setAttribute('aria-expanded', 'false');
    resetPreview();
    tools.hidden = true;
    updateTrigger();
  }
  function openMenu(cell, x, y) {
    active = cell;
    trigger.disabled = false;
    const table = active.closest('table');
    const size = table.style.width;
    if (size.endsWith('px')) setSize(parseFloat(size), 'px');
    else setSize(size.endsWith('%') ? parseFloat(size) : 100, '%');
    const row = active.parentElement;
    tools.querySelector('[value=header]').textContent = Array.from(table.rows[0].cells).every(
      (c) => c.tagName === 'TH',
    )
      ? 'Remove header'
      : 'Header row';
    tools.querySelector('[value=split]').disabled = active.colSpan === 1 && active.rowSpan === 1;
    tools.querySelector('[value=right]').disabled = !active.nextElementSibling;
    const fill = active.style.backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
    tools.querySelector('[type=color]').value = fill
      ? '#' +
        fill
          .slice(1)
          .map((n) => Number(n).toString(16).padStart(2, '0'))
          .join('')
      : '#dce6ff';
    tools.querySelector('[value=down]').disabled =
      row.rowIndex + active.rowSpan >= table.rows.length;
    tools.querySelector('[value=deleteRow]').disabled = table.rows.length === 1;
    tools.querySelector('[value=deleteColumn]').disabled =
      table.rows[0].cells.length === 1 && table.rows[0].cells[0]?.colSpan === 1;
    tools.hidden = false;
    tools.style.left = Math.max(8, Math.min(x, innerWidth - tools.offsetWidth - 8)) + 'px';
    tools.style.top = Math.max(8, Math.min(y, innerHeight - tools.offsetHeight - 8)) + 'px';
    tools.scrollTop = 0;
    tools.querySelector('button').focus({ preventScroll: true });
  }
  edit.addEventListener('contextmenu', (e) => {
    const cell = e.target.closest('td,th');
    if (!cell) return;
    e.preventDefault();
    openMenu(cell, e.clientX, e.clientY);
  });
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!tools.hidden && !tools.contains(e.target) && !trigger.contains(e.target)) closeMenu();
    },
    true,
  );
  document.addEventListener('focusin', (e) => {
    if (!tools.hidden && !tools.contains(e.target) && !trigger.contains(e.target)) closeMenu();
  });
  tools.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu();
      if (edit.contains(active)) focus(active);
    }
  });
  window.addEventListener('resize', closeMenu);
  edit.addEventListener('scroll', closeMenu);
  function focus(cell) {
    edit.focus();
    getSelection().collapse(cell, 0);
    cell.scrollIntoView({ block: 'nearest' });
  }
  function replace(original, table, x, y) {
    // One native edit keeps structure changes in the WebView undo stack.
    const index = Array.from(edit.querySelectorAll('table')).indexOf(original);
    edit.focus();
    const range = document.createRange();
    range.selectNode(original);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('insertHTML', false, table ? table.outerHTML : '<p><br></p>');
    const inserted = table && edit.querySelectorAll('table')[index];
    if (inserted) {
      const cells = slots(inserted);
      if (cells?.[y]?.[x]) focus(cells[y][x]);
    }
  }
  function change(action, value) {
    closeMenu();
    if (!active || !edit.contains(active)) return;
    const original = active.closest('table');
    if (action === 'deleteTable') {
      dialog(
        'Delete table?',
        'All rows and columns will be removed.',
        () => {
          if (edit.contains(original)) replace(original, null);
        },
        'Delete',
      );
      return;
    }
    const table = original.cloneNode(true);
    let y = active.parentElement.rowIndex;
    const cell = table.rows[y].cells[active.cellIndex];
    const grid = slots(table);
    if (!grid) {
      dialog(
        'Unsupported table layout',
        'This table has uneven rows or unsupported spans.',
        () => {},
        'OK',
      );
      return;
    }
    let x = grid[y].indexOf(cell);
    const rows = grid.length,
      cols = grid[0].length;
    const group = table.querySelector(':scope > colgroup');
    // Dragged columns share 100%. Leave space for new columns.
    const proportional = group?.children.length === cols &&
      Array.from(group.children).every(col => col.style.width.endsWith('%'));
    function distribute(available) {
      const others = Array.from(group.children);
      const sum = others.reduce((n, col) => n + parseFloat(col.style.width), 0);
      if (sum > 0) for (const col of others)
        col.style.width = (parseFloat(col.style.width) * available / sum) + '%';
    }
    if (action === 'above' || action === 'below' || action === 'append') {
      y = action === 'append' ? rows : action === 'above' ? y : y + cell.rowSpan;
      if (action === 'append') x = 0;
      const line = Array.from({ length: cols }, (_, i) =>
        y && grid[y - 1][i] === grid[y]?.[i] ? grid[y - 1][i] : blank(false),
      );
      grid.splice(y, 0, line);
      table.insertRow(y);
    } else if (action === 'before' || action === 'after') {
      if (action === 'after') x += cell.colSpan;
      for (const line of grid) {
        const cross = x && line[x - 1] === line[x];
        line.splice(x, 0, cross ? line[x - 1] : blank(line.every((c) => c.tagName === 'TH')));
      }
      if (group) {
        const added = document.createElement('col');
        if (proportional) {
          distribute(100 * cols / (cols + 1));
          added.style.width = 100 / (cols + 1) + '%';
        }
        group.insertBefore(added, group.children[x] || null);
      }
    } else if (action === 'deleteRow' && rows > 1) {
      grid.splice(y, 1);
      table.deleteRow(y);
      y = Math.min(y, rows - 2);
    } else if (action === 'deleteColumn' && cols > 1) {
      for (const line of grid) line.splice(x, 1);
      group?.children[x]?.remove();
      if (proportional) distribute(100);
      x = Math.min(x, cols - 2);
    } else if (action === 'right' || action === 'down') {
      const horizontal = action === 'right';
      const other = horizontal ? grid[y][x + cell.colSpan] : grid[y + cell.rowSpan]?.[x];
      if (
        !other ||
        (horizontal
          ? other.rowSpan !== cell.rowSpan || grid[y - 1]?.[x + cell.colSpan] === other
          : other.colSpan !== cell.colSpan || grid[y + cell.rowSpan][x - 1] === other)
      ) {
        dialog('Cannot merge cells', 'Split the adjacent merged cells first.', () => {}, 'OK');
        return;
      }
      if (other.innerHTML !== '<br>' && other.childNodes.length) {
        if (cell.innerHTML === '<br>') cell.replaceChildren();
        else cell.append(document.createElement('br'));
        cell.append(...other.childNodes);
      }
      for (const line of grid)
        line.forEach((c, i) => {
          if (c === other) line[i] = cell;
        });
    } else if (action === 'split') {
      grid.forEach((line, j) =>
        line.forEach((c, i) => {
          if (c === cell && (i !== x || j !== y)) line[i] = blank(cell.tagName === 'TH');
        }),
      );
    } else if (action === 'header') {
      const header = !grid[0].every((c) => c.tagName === 'TH');
      for (const old of new Set(grid[0])) {
        const next = blank(header);
        for (const attr of old.attributes) next.setAttribute(attr.name, attr.value);
        next.replaceChildren(...old.childNodes);
        for (const line of grid)
          line.forEach((c, i) => {
            if (c === old) line[i] = next;
          });
      }
    } else if (action === 'fill') {
      cell.style.backgroundColor = value;
    } else if (action === 'tableWidth') {
      table.style.width = value;
    } else return;
    rebuild(table, grid);
    replace(original, table, x, y);
  }
  tools.onmousedown = (e) => {
    if (e.target.closest('button')) e.preventDefault();
  };
  tools.onclick = (e) => {
    const button = e.target.closest('button');
    if (button?.value === 'clear') change('fill', '');
    else if (button) change(button.value);
  };
  tools.onchange = (e) => {
    const control = e.target;
    if (control === unit || control === amount || control === tableWidth) {
      resetPreview();
      if (!active || !edit.contains(active)) return;
      const table = active.closest('table');
      if (control === unit) {
        const pixels = table.getBoundingClientRect().width;
        const available = availableWidth(table);
        setSize(unit.value === 'px' ? pixels : (pixels * 100) / Math.max(1, available), unit.value);
      } else if (control === amount) {
        if (!amount.value) {
          amount.value = tableWidth.value;
          return;
        }
        setSize(amount.valueAsNumber, unit.value);
      }
      change('tableWidth', tableWidth.value + unit.value);
    } else if (control.type === 'color') change('fill', control.value);
  };
  amount.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      amount.blur();
    }
  };

  edit.addEventListener('keydown', (e) => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      const cell = current();
      if (!cell) return;
      e.preventDefault();
      const rect = cell.getBoundingClientRect();
      openMenu(cell, rect.left, rect.bottom);
      return;
    }
    if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    active = current();
    if (!active) return;
    const cells = Array.from(active.closest('table').rows).flatMap((row) => Array.from(row.cells));
    const next = cells[cells.indexOf(active) + (e.shiftKey ? -1 : 1)];
    if (!next && e.shiftKey) return;
    e.preventDefault();
    if (next) focus(next);
    else change('append');
  });
}
