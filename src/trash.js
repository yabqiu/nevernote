const $ = id => document.getElementById(id);

export function setupTrash(getNotes, save, openNote) {
  const panel = $('trashPanel'), rows = $('trashRows');
  function keys() {
    const notes = getNotes();
    return Object.keys(notes).filter(k => notes[k].deleted && notes[k].trashedAt)
      .sort((a,b) => notes[b].trashedAt - notes[a].trashedAt);
  }
  function purge(ids) {
    const notes = getNotes();
    const selected = ids.map(k => [k, notes[k]]);
    const message = ids.length === 1 ? 'Delete “' + (notes[ids[0]].title || 'Untitled') + '” forever?'
      : 'Permanently delete ' + ids.length + ' notes?';
    $('purgeTitle').textContent = message;
    $('purgeConfirm').onclick = () => {
      const changes = {};
      for (const [key, note] of selected) {
        if (getNotes()[key] !== note || !note.trashedAt) continue;
        changes[key] = {deleted:true, time:Math.max(Date.now(), note.time + 1)};
      }
      $('purgeDialog').close();
      if (Object.keys(changes).length) save(changes);
    };
    $('purgeDialog').showModal();
  }
  function refresh() {
    const ids = keys();
    $('trashCount').textContent = ids.length || '';
    if (!panel.open) return;
    $('emptyTrash').disabled = !ids.length;
    rows.replaceChildren();
    if (!ids.length) rows.textContent = 'Trash is empty.';
    for (const key of ids) {
      const note = getNotes()[key];
      const row = document.createElement('div');
      row.innerHTML = '<div><b></b><small></small></div><button>Restore</button><button class="danger">Delete forever</button>';
      const [info, restore, remove] = row.children;
      info.firstChild.textContent = info.title = note.title || 'Untitled';
      info.lastChild.textContent = 'Deleted ' + new Date(note.trashedAt).toLocaleString('en-US');
      restore.onclick = () => {
        if (getNotes()[key] !== note) return refresh();
        const { deleted, trashedAt, ...restored } = note;
        restored.time = Math.max(Date.now(), note.time + 1);
        panel.close();
        save({[key]:restored});
        openNote(key);
      };
      remove.onclick = () => purge([key]);
      rows.append(row);
    }
  }
  $('openTrash').onclick = () => { panel.showModal(); refresh(); };
  $('closeTrash').onclick = () => panel.close();
  $('emptyTrash').onclick = () => purge(keys());
  $('purgeCancel').onclick = () => $('purgeDialog').close();
  $('purgeDialog').onclose = () => { $('purgeConfirm').onclick = null; };
  return refresh;
}
