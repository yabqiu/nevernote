// Color partial diagrams independently of the asynchronous Mermaid renderer.
const rules = {
  comment: /%%[^\n]*/,
  arrow: /[|o}{]{2}(?:--|\.\.)[|o}{]{2}|(?:<<?|[*o])?(?:--+|==+|-\.+-|->?)[<>x)]{1,2}|--+|==+|-\.-/,
  string: /"(?:\\[^\n]|[^"\\\n])*"?|\|[^|\n]+\||\[[^\]\n]*\]|\{[^{}\n]*\}/,
  keyword: /\b(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|mindmap|timeline|gitGraph|journey|quadrantChart|requirementDiagram|C4Context|sankey-beta|xychart-beta|block-beta|architecture-beta|kanban|packet-beta|radar-beta|treemap-beta)\b/,
  type: /\b(?:TD|TB|BT|LR|RL|direction|subgraph|end|style|classDef|class|linkStyle|click|participant|actor|as|activate|deactivate|alt|else|opt|loop|par|and|rect|break|critical|Note|over|state|title|section|dateFormat|axisFormat|tickInterval|excludes|after|done|active|crit|milestone|showData|PK|FK|UK)\b/,
  number: /#[\da-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:ms|[smhdw])?\b/,
};
const tokens = new RegExp(Object.entries(rules).map(([name, rule]) =>
  '(?<' + name + '>' + rule.source + ')').join('|'), 'g');

export function paintMermaid(layer, source) {
  const fragment = document.createDocumentFragment();
  let offset = 0;
  for (const match of source.matchAll(tokens)) {
    if (offset < match.index) fragment.append(source.slice(offset, match.index));
    const span = document.createElement('span');
    span.className = 'hljs-' + Object.keys(match.groups).find(key => match.groups[key] !== undefined);
    span.textContent = match[0];
    fragment.append(span);
    offset = match.index + match[0].length;
  }
  fragment.append(source.slice(offset));
  layer.replaceChildren(fragment);
}
