import {parseFragment} from 'parse5';

export const sizes = ['10','12','14','16','18','20','24','28','32','36'];
const tags = new Map([['b','bold'],['strong','bold'],['i','italic'],['em','italic'],
  ['u','underline'],['s','strike'],['strike','strike'],['del','strike']]);
const ignored = new Set(['script','style','iframe','object','embed','template','svg','math','noscript']);

// Store only the same text runs used by the DOCX exporter. Never replay raw markup.
export function editorInput(body) {
  const html = body.content;
  if (typeof html!=='string' || html.length>100000 || html.includes('\0') || !html.isWellFormed()) return {};
  const runs = [];
  let length = 0;
  let blockEnded = false;
  function append(insert,attributes={}) {
    if (!insert) return;
    if (blockEnded && length && !runs.at(-1).insert.endsWith('\n')) runs.push({insert:'\n'});
    blockEnded = false;
    length += insert.length;
    runs.push(Object.keys(attributes).length ? {insert,attributes} : {insert});
  }
  function visit(n,style,depth) {
    if (depth>64 || runs.length>5000 || length>10000) throw new RangeError();
    const tag = n.tagName;
    if (ignored.has(tag)) return;
    if (n.nodeName==='#text') return append(n.value.replaceAll('\u200b',''),style);
    if (tag==='br') return append('\n');
    const block = tag==='div' || tag==='p' || tag==='li';
    if (block) blockEnded = true;
    const attrs = {...style};
    if (tags.has(tag)) attrs[tags.get(tag)] = true;
    const css = n.attrs?.find(attr=>attr.name==='style')?.value ?? '';
    const size = css.match(/(?:^|;)\s*font-size\s*:\s*(\d+)px\s*(?:;|$)/i)?.[1];
    if (sizes.includes(size)) attrs.size = size;
    for (const child of n.childNodes ?? []) visit(child,attrs,depth+1);
    if (block) blockEnded = true;
  }
  try {
    visit(parseFragment(html),{},0);
  } catch (error) {
    if (error instanceof RangeError) return {};
    throw error;
  }
  return {...body,content:runs.map(run=>run.insert).join(''),formatting:runs};
}

function renderRun({insert,attributes={}}) {
  let html = insert.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','<br>');
  for (const tag of ['b','i','u','s']) {
    if (attributes[tags.get(tag)]) html = '<'+tag+'>'+html+'</'+tag+'>';
  }
  if (sizes.includes(attributes.size)) html = '<span style="font-size: '+attributes.size+'px">'+html+'</span>';
  return html;
}

export function editorNote(note) {
  const {formatting,content,...fields} = note;
  const date = note.created_at ? new Date(note.created_at).toISOString().slice(0,10).split('-').reverse().join('.') : '';
  return {...fields,title:note.title ?? content.slice(0,80),date,text:content,
    content:(formatting ?? [{insert:content}]).map(renderRun).join('')};
}
