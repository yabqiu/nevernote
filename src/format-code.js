import { format as sqlFormat } from 'sql-formatter';
const native = new Set(['java', 'cpp', 'csharp', 'python', 'rust', 'scala', 'terraform']);
const pending = new Map();
let serial = 0;
export function formatReply(request, data, error) {
  const job = pending.get(request);
  if (!job) return;
  pending.delete(request);
  clearTimeout(job.timer);
  if (error) job.reject(new Error(error));
  else job.resolve(data);
}
function nativeFormat(lang, source) {
  return new Promise((resolve, reject) => {
    const request = ++serial;
    const timer = setTimeout(() => formatReply(request, null, 'Formatter timed out.'), 20000);
    pending.set(request, { resolve, reject, timer });
    window.ipc.postMessage(JSON.stringify({ op: 'formatCode', lang, source, request }));
  });
}
import xml from 'xml-formatter';
import { format } from 'prettier/standalone';
import babel from 'prettier/plugins/babel';
import estree from 'prettier/plugins/estree';
import typescript from 'prettier/plugins/typescript';
import postcss from 'prettier/plugins/postcss';
import html from 'prettier/plugins/html';

const parsers = new Map(
  Object.entries({
    javascript: 'babel',
    js: 'babel',
    typescript: 'typescript',
    ts: 'typescript',
    json: 'json',
    css: 'css',
    scss: 'scss',
    less: 'less',
    html: 'html',
    xml: 'xml',
    tf: 'terraform',
    hcl: 'terraform',
    tfvars: 'terraform',
    sql: 'sql',
    'c++': 'cpp',
    cs: 'csharp',
    'c#': 'csharp',
    py: 'python',
    rs: 'rust',
  }),
);

function formatXML(source) {
  // A pasted fragment may contain several siblings without a document root.
  const fragment = !/^<\?xml\s|<!DOCTYPE\s/i.test(source);
  const input = fragment ? '<fragment>' + source + '</fragment>' : source;
  const doc = new DOMParser().parseFromString(input, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('Invalid XML');
  const result = xml(input, {
    indentation: '  ',
    lineSeparator: '\n',
    collapseContent: true,
    strictMode: true,
  });
  const output = !fragment
    ? result
    : result
        .slice('<fragment>'.length, -'</fragment>'.length)
        .replace(/^\n|\n$/g, '')
        .replace(/^  /gm, '');
  // Reject changes to significant text, including whitespace inside CDATA.
  function content(tree) {
    const walker = document.createTreeWalker(
      tree,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION,
    );
    const parts = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (
        node.data.trim() ||
        node.nodeType === 4 ||
        node.parentElement?.closest('[xml\\:space="preserve"]')
      )
        parts.push(node.data);
    }
    return JSON.stringify(parts);
  }
  const checked = new DOMParser().parseFromString(
    fragment ? '<fragment>' + output + '</fragment>' : output,
    'application/xml',
  );
  if (checked.querySelector('parsererror') || content(checked) !== content(doc))
    throw Error('Unsafe XML change');
  return output;
}

export function setupFormat(field, resolve, paint, status) {
  const button = document.getElementById('formatCode');
  button.onclick = async () => {
    const source = field.value;
    const lang = resolve();
    const parser = native.has(lang) ? lang : parsers.get(lang);
    paint();
    if (!source.trim()) return;
    if (!parser) {
      status.textContent = 'Formatting unavailable for ' + lang;
      return;
    }
    button.disabled = true;
    try {
      const result = native.has(parser)
        ? await nativeFormat(parser, source)
        : parser === 'sql'
          ? sqlFormat(source, { keywordCase: 'upper', tabWidth: 2 })
          : parser === 'xml'
            ? formatXML(source.trim())
            : await format(source, {
                parser,
                plugins: [babel, estree, typescript, postcss, html],
                tabWidth: 2,
                printWidth: 90,
              });
      if (!field.isConnected || field.value !== source || resolve() !== lang) return;
      const next = result.trimEnd() + (source.endsWith('\n') ? '\n' : '');
      if (next !== source) {
        field.focus();
        field.select();
        if (!document.execCommand('insertText', false, next)) field.value = next;
        field.setSelectionRange(0, 0);
        field.scrollTop = field.scrollLeft = 0;
      }
      paint();
      status.textContent = 'Formatted · ' + lang;
    } catch (error) {
      status.textContent = native.has(parser)
        ? 'Cannot format. ' + error.message
        : 'Cannot format. Check the syntax and language.';
    } finally {
      button.disabled = false;
    }
  };
  field.addEventListener('keydown', (e) => {
    if (e.shiftKey && e.altKey && e.code === 'KeyF') {
      e.preventDefault();
      button.click();
    }
  });
}
