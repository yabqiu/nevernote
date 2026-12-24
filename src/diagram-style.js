import { parseDocument } from 'yaml';

const $ = id => document.getElementById(id);
const palettes = {
  Pastel: ['#dbeafe','#ede9fe','#d1fae5','#fef3c7','#ffe4e6','#cffafe'],
  Ocean: ['#cdeaff','#c8f3ee','#d7defe','#b9e6f6','#deefff'],
  Rose: ['#fbdbe7','#f8e4d3','#f2defa','#ffeada','#f8d4d4'],
  Frost: ['#dceaff','#e2eaf1','#ddf5f3','#e8e4fd','#f1eddc'],
  Warm: ['#ffdfc4','#ffeeb8','#ffdadd','#f6d4bb','#ffedda'],
  Monochrome: ['#edf0f2','#d1d6de','#fafafa','#dce1e6'],
  Dark: ['#293f63','#4a365f','#1c5048','#594324','#622f45'],
};
const front = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;
const generated = /\n?^%% Nevernote auto colors\n(?:style [^\n]*\n)*%% End auto colors[ \t]*$/m;
const manual = /^%% Node color\nstyle ([^\s]+) ([^\n]+)$/gm;
function settings(source) {
  const yaml = source.match(front)?.[1] || '';
  const doc = parseDocument(yaml);
  return {doc,look:doc.getIn(['config','look']) || 'classic'};
}
function colors() {
  const theme = document.documentElement.dataset.theme;
  return palettes[{ocean:'Ocean',paper:'Warm',graphite:'Monochrome',dark:'Dark',rose:'Rose',frost:'Frost'}[theme]] || palettes.Pastel;
}
function configure(source, look) {
  const {doc} = settings(source);
  if (doc.errors.length) throw Error('Fix the Mermaid header before changing its style.');
  if (look) doc.setIn(['config','look'],look);
  else {
    const [primaryColor,secondaryColor,tertiaryColor] = colors();
    const css = getComputedStyle(document.documentElement);
    const text = css.getPropertyValue('--ui-text').trim();
    const line = css.getPropertyValue('--ui-strong').trim();
    const paper = css.getPropertyValue('--ui-paper').trim();
    const vars = {primaryColor,secondaryColor,tertiaryColor,primaryBorderColor:line,
      primaryTextColor:text,secondaryTextColor:text,tertiaryTextColor:text,lineColor:line,
      background:paper,darkMode:colors()===palettes.Dark,textColor:text,edgeLabelBackground:paper,
      pieLegendTextColor:text,pieTitleTextColor:text};
    doc.setIn(['config','theme'],'base');
    for (const [k,v] of Object.entries(vars)) doc.setIn(['config','themeVariables',k],v);
  }
  return '---\n'+doc.toString().trim()+'\n---\n'+source.replace(front,'');
}

export function newDiagramSource(source) {
  const draft = configure(source, 'handDrawn');
  return /^\s*(flowchart|graph)\b/i.test(source) ? autoColors(draft, []) : draft;
}

// Apply the current palette to a render-only copy, including diagrams saved by older versions.
export function themedSource(source) {
  const block = source.match(generated)?.[0];
  if (block) source = autoColors(source,Array.from(block.matchAll(/^style (\S+)/gm),m=>m[1]));
  // Keep manually chosen fills readable unless the user also chose a text color.
  source = source.replace(manual,(line,id,props)=>{
    const fill = props.match(/(?:^|,)fill:#([a-f0-9]{6})(?:,|$)/i);
    if (!fill || /(?:^|,)color:/.test(props)) return line;
    const [r,g,b] = fill[1].match(/../g).map(hex=>parseInt(hex,16));
    return line + ',color:' + (0.299*r+0.587*g+0.114*b > 145 ? '#1e293b' : '#ffffff');
  });
  return configure(source);
}

// Keep hand-authored style rules intact. Only regenerate the delimited palette.
function autoColors(source, ids) {
  const original = source.replace(generated,'');
  const skip = new Set(Array.from(original.matchAll(/(?:^|;)[ \t]*style\s+([^\s;]+)/gm),m=>m[1]));
  const palette = colors();
  const dark = palette === palettes.Dark;
  const rows = ids.filter(id=>!skip.has(id)).map((id,i) =>
    'style '+id+' fill:'+palette[i%palette.length]+',stroke:'+(dark?'#b2c6ff':'#64748b')+',color:'+(dark?'#f1f5ff':'#1e293b'));
  return original+'\n%% Nevernote auto colors\n'+rows.map(row=>row+'\n').join('')+'%% End auto colors';
}

// Measure only plain geometry. No scripts, links, styles or user markup enter the document.
function nodes(svg) {
  const root = new DOMParser().parseFromString(svg,'image/svg+xml').documentElement;
  const [x,y,w,h] = root.getAttribute('viewBox')?.split(/[ ,]+/).map(Number) || [];
  if (!(w>0 && h>0)) return [];
  const make = name => document.createElementNS('http://www.w3.org/2000/svg',name);
  const probe = make('svg');
  probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;inset:0';
  const entries = [];
  for (const node of root.querySelectorAll('g.node,g.rough-node')) {
    const id = node.id.match(/flowchart-([\p{L}\p{N}_.-]+)-\d+$/u)?.[1];
    if (!id) continue;
    const group = make('g');
    for (const shape of node.querySelectorAll('path,rect,circle,ellipse,polygon,polyline')) {
      if (shape.closest('defs,.label')) continue;
      const copy = make(shape.localName);
      for (const attr of ['x','y','width','height','d','r','cx','cy','rx','ry','points','transform'])
        if (shape.hasAttribute(attr)) copy.setAttribute(attr,shape.getAttribute(attr));
      group.append(copy);
    }
    const transforms = [];
    for (let el=node; el && el!==root; el=el.parentElement)
      if (el.hasAttribute('transform')) transforms.unshift(el.getAttribute('transform'));
    group.setAttribute('transform',transforms.join(' '));
    probe.append(group);
    entries.push({id,group});
  }
  document.body.append(probe);
  try {
    return entries.flatMap(({id,group})=>{
      const box = group.getBBox(), matrix = group.getCTM();
      if (!matrix || !box.width || !box.height) return [];
      const point = new DOMPoint(box.x,box.y).matrixTransform(matrix);
      return [{id,left:(point.x-x)/w,top:(point.y-y)/h,width:box.width/w,height:box.height/h}];
    });
  } finally { probe.remove(); }
}

export function diagramStyles(field,preview,update) {
  const look = $('diagramLook'), auto = $('diagramAuto');
  const panel = $('nodeColors');
  let items = [], selected;
  function commit(source) {
    if (field.value === source) return;
    const {selectionStart,selectionEnd,scrollTop,scrollLeft} = field;
    field.value = source;
    field.setSelectionRange(selectionStart,selectionEnd);
    field.scrollTop = scrollTop;
    field.scrollLeft = scrollLeft;
    update(0);
  }
  function change(value) {
    try { commit(configure(field.value,value)); }
    catch { $('diagramStatus').textContent = 'Fix the Mermaid header before changing its style.'; }
  }
  look.onchange = () => change(look.value);
  auto.onchange = () => commit(auto.checked ? autoColors(field.value,items.map(i=>i.id)) : field.value.replace(generated,''));
  function close() { panel.hidden = true; selected = null; }
  function manualStyle(id) {
    const line = Array.from(field.value.matchAll(manual)).find(m=>m[1] === id)?.[2];
    return Object.fromEntries((line || '').split(',').filter(Boolean).map(s=>s.split(':')));
  }
  function paint(key,value) {
    const id = selected;
    const properties = manualStyle(id);
    const source = field.value.replace(manual,(match,name)=>name===id ? '' : match).replace(/\n+$/,'');
    if (!key) { close(); commit(source); return; }
    properties[key] = value;
    commit(source+'\n%% Node color\nstyle '+id+' '+Object.entries(properties).map(([k,v])=>k+':'+v).join(','));
  }
  for (const [key,name,options] of [
    ['fill','Fill',palettes.Pastel],
    ['stroke','Border',['#2563eb','#7c3aed','#059669','#d97706','#e11d48','#475569']],
    ['color','Text',['#1e293b','#3730a3','#065f46','#92400e','#9f1239','#ffffff']],
  ]) {
    const row = document.createElement('div');
    row.textContent = name;
    for (const value of options) {
      const button = document.createElement('button');
      button.type = 'button';
      button.style.backgroundColor = value;
      button.title = name+' '+value;
      button.setAttribute('aria-label',button.title);
      button.onclick = () => paint(key,value);
      row.append(button);
    }
    const input = document.createElement('input');
    input.type = 'color';
    input.dataset.property = key;
    input.title = 'Custom '+name.toLowerCase();
    input.onchange = () => paint(key,input.value);
    row.append(input);
    panel.append(row);
  }
  $('resetNode').onclick = () => paint();
  $('closeNode').onclick = close;
  $('modal').addEventListener('pointerdown',outside,true);
  function outside(e) { if (!panel.contains(e.target) && !e.target.closest('.nodeTarget')) close(); }
  function escape(e) {
    if (e.key === 'Escape' && !panel.hidden) { e.preventDefault(); close(); }
  }
  $('modal').addEventListener('keydown',escape,true);
  function open(item,button) {
    selected = item.id;
    $('nodeName').textContent = 'Node '+selected;
    const props = manualStyle(selected);
    for (const input of panel.querySelectorAll('input')) input.value = props[input.dataset.property] || '#64748b';
    panel.hidden = false;
    const box = button.getBoundingClientRect(), modal = $('modal'), bounds = modal.getBoundingClientRect();
    panel.style.left = Math.max(6,Math.min(box.left-bounds.left,modal.clientWidth-panel.offsetWidth-6))+'px';
    const top = box.bottom+6+panel.offsetHeight < bounds.bottom ? box.bottom+6 : box.top-panel.offsetHeight-6;
    panel.style.top = modal.scrollTop + Math.max(6,top-bounds.top)+'px';
  }
  function layout() {
    const img = preview.querySelector('img');
    if (!img || !items.length) return;
    const w = img.clientWidth, h = img.clientHeight, scale = Math.min(w/img.naturalWidth,h/img.naturalHeight);
    const width = img.naturalWidth*scale, height = img.naturalHeight*scale;
    for (const [i,button] of preview.querySelectorAll('.nodeTarget').entries()) {
      const item = items[i];
      button.style.left = img.offsetLeft+(w-width)/2+item.left*width+'px';
      button.style.top = img.offsetTop+(h-height)/2+item.top*height+'px';
      button.style.width = item.width*width+'px';
      button.style.height = item.height*height+'px';
    }
  }
  const observer = new ResizeObserver(layout);
  return {
    sync(flow) {
      const config = settings(field.value);
      look.value = config.look;
      auto.parentElement.hidden = !flow;
      auto.checked = generated.test(field.value);
      auto.disabled = true;
      preview.querySelectorAll('.nodeTarget').forEach(el=>el.remove());
      observer.disconnect();
      if (field === document.activeElement) close();
    },
    prepare(svg,flow) {
      items = flow ? nodes(svg) : [];
      if (items.length && auto.checked) {
        const source = autoColors(field.value,items.map(item=>item.id));
        if (source !== field.value) { commit(source); return false; }
      }
      return svg;
    },
    mount(image) {
      auto.disabled = !items.length;
      if (!items.length) return;
      for (const item of items) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'nodeTarget';
        button.title = 'Set colors for '+item.id;
        button.setAttribute('aria-label',button.title);
        button.onclick = () => open(item,button);
        preview.append(button);
      }
      observer.observe(image);
      layout();
    },
    dispose() {
      observer.disconnect();
      $('modal').removeEventListener('pointerdown',outside,true);
      $('modal').removeEventListener('keydown',escape,true);
    },
  };
}
