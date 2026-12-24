// Offsets include soft breaks and ignore the markup added by syntax highlighting.
function codeText(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let text = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) text += n.data;
    else if (n.nodeName === 'BR') text += '\n';
  }
  return text;
}

function point(pre, offset) {
  const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) {
      if (offset <= n.length) return [n,offset];
      offset -= n.length;
    } else if (n.nodeName === 'BR') {
      if (!offset) return [n.parentNode,Array.prototype.indexOf.call(n.parentNode.childNodes,n)];
      offset--;
    }
  }
  return [pre,pre.childNodes.length];
}

export function indentCode(event, pre) {
  if (event.key !== 'Tab' || event.isComposing || event.defaultPrevented ||
      event.metaKey || event.ctrlKey || event.altKey) return;
  const field = event.target;
  let text, start, end;
  const selection = getSelection();
  if (pre) {
    const range = selection.getRangeAt(0);
    if (!pre.contains(range.commonAncestorContainer)) return;
    const prefix = document.createRange();
    prefix.selectNodeContents(pre);
    prefix.setEnd(range.startContainer,range.startOffset);
    start = codeText(prefix.cloneContents()).length;
    end = start + codeText(range.cloneContents()).length;
    text = codeText(pre);
  } else {
    text = field.value;
    start = field.selectionStart;
    end = field.selectionEnd;
  }
  event.preventDefault();
  if (start === end && !event.shiftKey) {
    document.execCommand('insertText',false,'    ');
    return;
  }
  const from = text.slice(0,start).lastIndexOf('\n') + 1;
  const nextBreak = text.indexOf('\n',end);
  const to = end > start && text[end-1] === '\n' ? end-1 : nextBreak < 0 ? text.length : nextBreak;
  const lines = text.slice(from,to);
  const replacement = event.shiftKey ? lines.replace(/^(?:\t| {1,4})/gm,'') : lines.replace(/^/gm,'    ');
  if (replacement === lines) return;
  function select(a,b) {
    if (pre) selection.setBaseAndExtent(...point(pre,a),...point(pre,b));
    else field.setSelectionRange(a,b);
  }
  select(from,to);
  if (pre && replacement.includes('\n')) {
    const span = document.createElement('span');
    span.textContent = replacement;
    document.execCommand('insertHTML',false,span.innerHTML);
  } else if (replacement) document.execCommand('insertText',false,replacement);
  else document.execCommand('delete');
  if (start === end) {
    const pos = Math.max(from,start+replacement.length-lines.length);
    select(pos,pos);
  } else select(from,from+replacement.length);
}
