// Build the local dependency explorer from project sources, without running
// application code. Never read environment files, runtime records or archives.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const { posix } = path;
const text = id => fs.readFileSync(path.join(root, id), 'utf8').replace(/\r\n/g, '\n');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function scan(folder) {
  return fs.readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap(entry => {
    const key = `${folder}/${entry.name}`;
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) return [];
    if (entry.isDirectory()) return scan(key);
    return entry.isFile() && /\.(?:[mc]?js|html|css|webmanifest)$/.test(key) ? [key] : [];
  });
}
const inputs = ['api', 'backend/src', 'frontend', 'tests', 'scripts'].flatMap(scan)
  .concat(['backend/server.js','backend/data/ratecard.json','backend/supabase.sql','vercel.json','package.json']).sort();
const ids = new Set(inputs);
const layer = id => id.startsWith('tests/') ? 'Tests' : id.startsWith('scripts/') ? 'Tools' :
  id.startsWith('frontend/') ? 'Interface' : id.startsWith('api/') || /server\.js$/.test(id) ? 'Entry' :
  /\.(?:json|sql)$/.test(id) ? 'Data & config' : 'Business logic';
const links = new Map();
function add(from, to, kind) {
  if (!ids.has(to) || from === to) return;
  const k = `${from}:${to}`;
  if (!links.has(k)) links.set(k, { from, to, kind });
}
function connect(id, relative, kind) {
  let key = relative.startsWith('/') ? 'frontend' + relative : posix.join(posix.dirname(id), relative);
  key = key.split(/[?#]/)[0];
  for (const suffix of ['', '.js', '.cjs', '.mjs', '/index.js']) {
    if (ids.has(key + suffix)) return add(id, key + suffix, kind);
  }
  // Some fixture modules execute a child process relative to project root.
  if (id.startsWith('tests/')) add(id, posix.normalize(relative) + '.js', 'fixture');
}
const nodes = inputs.map(id => {
  const code = text(id);
  const external = new Set();
  if (/\.[cm]?js$/.test(id)) {
    const literal = /(?:\b(?:require|import)\s*\(\s*|\bfrom\s+|^\s*import\s+)["']([.\w@/-]+)["']/gm;
    for (const [,item] of code.matchAll(literal)) {
      if (item.startsWith('.')) connect(id, item, 'import');
      else if (/^[@\w-]+(?:\/[\w-]+)*$/.test(item)) external.add(item);
    }
    if (id.startsWith('frontend/') && /(?:api|fetch)\(\s*['"`]\/api\//.test(code)) add(id, 'backend/server.js', 'HTTP');
  }
  if (id.endsWith('.html')) {
    for (const [,asset] of code.matchAll(/<(?:link|script)\b[^>]*?\b(?:href|src)=["']([^"']+)["']/gi)) {
      if (!asset.includes(':')) connect(id, asset, 'asset');
    }
  }
  return { id, layer: layer(id), lines: code.trimEnd().split('\n').length, digest: hash(code), external: [...external].sort() };
});
// Non-import connections are labelled, not inferred module imports.
add('backend/src/db.js', 'backend/data/ratecard.json', 'starter data');
add('backend/src/db.js', 'backend/supabase.sql', 'optional RPC');
add('backend/server.js', 'frontend/index.html', 'serves');
add('backend/server.js', 'frontend/enquiry.html', 'serves');
add('tests/platform.cjs', 'backend/supabase.sql', 'fixture');
add('vercel.json', 'api/index.js', 'rewrite');
for (const name of JSON.stringify(JSON.parse(text('package.json')).scripts).match(/(?:tests|scripts|backend)\/[.\w/-]+\.[cm]?js/g) || []) {
  add('package.json', name, 'command');
}
const edges = [...links.values()];
const serial = JSON.stringify({ nodes, edges }).replaceAll('<','\\u003c');
const fingerprint = hash(serial).slice(0, 12);
const target = 'docs/knowledge-graph.html';
const document = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>QuoteDesk · Dependency explorer</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f1f6f9;color:#17384b;font:14px/1.5 'Segoe UI',system-ui,sans-serif}
header{padding:23px 4vw;background:#122f42;color:white;display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap}
h1,h2,p{margin:0}h1{font-size:24px;letter-spacing:-.6px}h2{font-size:21px;letter-spacing:-.4px;overflow-wrap:anywhere}header p{color:#bfdae5}
small,.muted{color:#566f80}.tag,header code{font:600 11px/1.4 'Segoe UI',sans-serif;letter-spacing:1px;text-transform:uppercase}
header code{border:1px solid #477287;padding:7px 13px;border-radius:20px;color:#abeadf}
.layout{max-width:1620px;display:grid;grid-template-columns:250px minmax(0,1fr);gap:20px;margin:24px auto;padding:0 3vw}
main,aside{min-width:0}aside,.box{background:white;border:1px solid #dce6ed;box-shadow:0 3px 8px #183e5505;border-radius:16px;padding:17px}
aside{position:sticky;top:14px;align-self:start;max-height:calc(100vh - 28px);display:flex;flex-direction:column;gap:10px}
button,select,input{font:inherit;color:inherit;background:white;border:1px solid #ccdae4;padding:9px 12px;border-radius:9px;max-width:100%;min-width:0}button{cursor:pointer;text-align:left;overflow-wrap:anywhere}
button:hover,button:focus-visible{border-color:#048675;color:#006453}button[aria-pressed=true]{background:#e6f5f1;border-color:#9cd8c9;color:#006654}
#list{overflow:auto;display:grid;gap:5px;scrollbar-width:thin}#list button{border-color:transparent;font-size:13px}#list button:hover{background:#f2f7fa}
#list small,.step small{display:block;margin-top:2px;font-size:11px}#focus{padding:20px 23px}#path{overflow-wrap:anywhere;display:block;margin:5px 0 16px}
.row{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.row .tag{color:#087965}.metrics{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}
.metrics span{background:#edf4f9;border-radius:10px;padding:8px 12px;font-size:13px}.metrics b{margin-right:6px}
#network{position:relative;display:grid;grid-template-columns:1fr .93fr 1fr;align-items:center;gap:6%;min-height:250px;padding:16px 0}
#network svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}#network section{position:relative;display:grid;gap:9px;min-width:0;z-index:1}
#network .tag{color:#496677}#network .step{width:100%;font-size:13px;line-height:1.2;padding:10px 13px;font-weight:600;box-shadow:0 2px 3px #14384708}
#central{background:#126759;color:white;border-radius:16px;padding:19px;overflow-wrap:anywhere;text-align:center;box-shadow:0 6px 20px #007a6517;position:relative;z-index:1}
#central b{display:block;font-size:17px;margin-bottom:4px}#central small{color:#c2f2e6}details{margin-top:14px}summary{font-weight:650;cursor:pointer}
#affected{display:flex;gap:7px;flex-wrap:wrap;padding-top:13px}#affected button{font-size:12px;padding:6px 9px}#affected small{display:block;color:#627c90}#affected:empty{display:none}footer{font-size:12px;margin:15px 2px}
@media(max-width:860px){.layout{grid-template-columns:1fr;margin:13px auto;gap:12px}aside{position:static;max-height:290px}#list{grid-template-columns:repeat(auto-fit,minmax(135px,1fr))}#network{grid-template-columns:1fr;gap:16px}#central{grid-row:1}#network svg{display:none}h1{font-size:21px}h2{font-size:18px}#focus{padding:16px}}
</style></head><body><header><div><h1>QuoteDesk · Dependency explorer</h1><p>${nodes.length} source files · ${edges.length} connections · local snapshot</p></div><code>Build ${fingerprint}</code></header>
<div class="layout"><aside><label class="tag" for="search">Find a component</label><input id="search" type="search" placeholder="Try payments or pricing">
<select id="layer" aria-label="Filter by layer"><option value="">All layers</option></select><small id="count"></small><nav id="list" aria-label="Project files"></nav></aside>
<main><div class="box" id="focus"><div class="row"><span class="tag" id="category"></span><button id="home">Start at billing</button></div><h2 id="name"></h2><code class="muted" id="path"></code>
<div class="metrics" id="stats"></div><div id="network"><svg aria-hidden="true"></svg><section id="callers"></section><div id="central"></div><section id="uses"></section></div>
<p id="packages" class="muted"></p></div><details open class="box"><summary id="impact"></summary><div id="affected"></div></details>
<footer class="muted">Select a node to follow it. Counts include transitive callers in the change-impact list. Literal imports, static assets and HTTP references are extracted from source. Storage, serving and rewrite edges are labelled separately. Runtime-only relationships may not appear. Regenerate with <b>npm run docs:build</b>. No runtime data is read.</footer></main></div>
<script>
const { nodes, edges } = ${serial};
const find = id => document.getElementById(id);
const index = new Map(nodes.map(n => [n.id, n]));
const base = id => id.split('/').at(-1);
const navigation = find('list');
const root = 'backend/src/payments.js';
let active = root;
function label(tag, value) {
  const el = document.createElement(tag);
  el.textContent = value;
  return el;
}
for (const group of new Set(nodes.map(n => n.layer))) find('layer').append(new Option(group,group));
function item(id, note) {
  const el = label('button',base(id));
  el.title = id;
  el.dataset.id = id;
  if (note) el.append(label('small',note));
  el.onclick = () => {
    if (location.hash === '#' + id) return;
    location.hash = id;
  };
  return el;
}
function filter() {
  const term = find('search').value.trim().toLowerCase();
  const layer = find('layer').value;
  const matches = nodes.filter(n => (!layer || layer === n.layer) && n.id.toLowerCase().includes(term));
  find('count').textContent = matches.length + ' of ' + nodes.length + ' components';
  navigation.replaceChildren(...matches.map(n => item(n.id,n.layer)));
  mark();
}
function mark() {
  for (const el of navigation.children) el.setAttribute('aria-pressed', String(el.dataset.id === active));
}
function column(id, title, rows, key) {
  const el = find(id);
  const heading = label('span',title);
  heading.className = 'tag';
  el.replaceChildren(heading);
  for (const edge of rows) {
    const file = edge[key];
    const btn = item(file, index.get(file).layer + ' · ' + edge.kind);
    btn.className = 'step';
    el.append(btn);
  }
  if (!rows.length) el.append(label('small','No static connections'));
}
function diagram() {
  const el = find('network');
  const svg = el.querySelector('svg');
  svg.replaceChildren();
  const container = el.getBoundingClientRect();
  const core = find('central').getBoundingClientRect();
  for (const button of el.querySelectorAll('button')) {
    const b = button.getBoundingClientRect();
    const left = b.left < core.left;
    const x = (left ? b.right : core.right) - container.left;
    const y = (left ? b.top + b.height/2 : core.top + core.height/2) - container.top;
    const u = (left ? core.left : b.left) - container.left;
    const v = (left ? core.top + core.height/2 : b.top + b.height/2) - container.top;
    const middle = (x+u)/2;
    const path = document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d',['M',x,y,'C',middle,y,middle,v,u,v].join(' '));
    path.setAttribute('stroke', left ? '#94b8cf':'#72bbaa');
    path.setAttribute('stroke-width',1.6);
    path.setAttribute('fill','none');
    svg.append(path);
  }
}
function redraw() {
  const target = location.hash.slice(1);
  active = index.has(target) ? target : root;
  const node = index.get(active);
  const incoming = edges.filter(e => e.to === active);
  const outgoing = edges.filter(e => e.from === active);
  const affected = new Set([active]);
  for (const id of affected) for (const e of edges) if (e.to === id) affected.add(e.from);
  affected.delete(active);
  find('name').textContent = base(active);
  find('path').textContent = active;
  find('category').textContent = node.layer;
  find('stats').replaceChildren(...[[incoming.length,'direct callers'],[outgoing.length,'dependencies'],[node.lines,'source lines']].map(([value, unit])=>{
    const chip = label('span',unit);
    chip.prepend(label('b',value));
    return chip;
  }));
  column('callers','Used by',incoming,'from');
  column('uses','Depends on',outgoing,'to');
  find('central').replaceChildren(label('b',base(active)), label('small',node.layer));
  find('packages').textContent = node.external.length ? 'Other imports: ' + node.external.join(', ') : '';
  find('impact').textContent = 'Potential change impact · ' + affected.size + ' files';
  find('affected').replaceChildren(...[...affected].map(id => item(id,index.get(id).layer)));
  mark();
  diagram();
}
find('home').onclick = () => { location.hash = root; };
find('search').oninput = filter;
find('layer').onchange = filter;
window.onhashchange = () => { redraw(); find('focus').scrollIntoView({ block:'start' }); };
new ResizeObserver(diagram).observe(find('network'));
filter();
redraw();
</script></body></html>
`;
if (process.argv.includes('--check')) {
  const required = ['PLAN','DECISIONS','ROADMAP','SYSTEM-ARCHITECTURE','USER-JOURNEY','INTEGRATIONS',
    'FEATURE-DEPENDENCIES','DEPLOYMENT-ARCHITECTURE','DATABASE-ERD','DATA-FLOW','AGENT-HANDOFF','MEETING-REPORT'];
  for (const name of required) if (!/^# /m.test(text(`docs/${name}.md`))) throw new Error('Missing documentation: '+ name);
  if (text(target) !== document) throw new Error('Stale dependency explorer. Review affected docs before rebuilding.');
} else {
  fs.writeFileSync(path.join(root, target), document);
}
console.log('Project sources:', nodes.length, 'Edges:', edges.length, 'Fingerprint:',fingerprint);
