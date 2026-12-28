/* dock.js - the side panel: Edit Cell, Plot, SQL Log, Schema, History. */
const Dock = {
  current: 'cell',
  cell: null,                          // {value, label, apply} - apply is null for read-only cells
  data: { columns: [], rows: [] },     // what Plot draws: the rows of the visible grid

  init() {
    Dock.body = el('div', { class: 'dock-body' });
    Dock.tabs = el('div', { class: 'dock-tabs', role: 'tablist', 'aria-label': T('Side panel') },
      [['cell', T('Edit Cell')], ['plot', T('Plot')], ['log', T('SQL Log')], ['schema', T('Schema')], ['history', T('History')], ['summary', T('Summary')]].map(([id, label]) =>
        button(label, () => { Look.setPanel(true); Dock.show(id); }, { role: 'tab', id: 'dock-' + id })));
    $('#dock').replaceChildren(Dock.tabs, Dock.body);
    new ResizeObserver(() => { if (Dock.current === 'plot') Dock.draw(); }).observe($('#dock'));
    Dock.show('cell');
  },

  show(id) {
    Dock.current = id;
    for (const b of Dock.tabs.children) b.setAttribute('aria-selected', String(b.id === 'dock-' + id));
    Dock.body.replaceChildren(...{ cell: Dock.cellView, plot: Dock.plotView, log: Dock.logView, schema: Dock.schemaView, history: Dock.historyView, summary: Summary.view }[id]());
    if (id === 'plot') Dock.draw();
  },

  setCell(cell) { Dock.cell = cell; if (Dock.current === 'cell') Dock.show('cell'); },
  /** all() reads every row, for "Plot all rows" */
  setData(columns, rows, all = null) { Dock.data = { columns, rows, all }; if (['plot', 'summary'].includes(Dock.current)) Dock.show(Dock.current); },

  // ---------------------------------------------------------------- Edit Cell

  mode: 'auto', wrap: true, pretty: true,

  /** Which editor fits a value: text, json, xml, hex or image. */
  modeOf(v) {
    if (v instanceof Uint8Array) return Dock.imageType(v) ? 'image' : 'hex';
    if (typeof v === 'string' && /^\s*[[{]/.test(v)) { try { JSON.parse(v); return 'json'; } catch { /* only looks like JSON */ } }
    return typeof v === 'string' && /^\s*<[?!a-zA-Z]/.test(v) && !new DOMParser().parseFromString(v, 'text/xml').querySelector('parsererror') ? 'xml' : 'text';
  },
  formatXml(text, indent = true) {
    const doc = new DOMParser().parseFromString(text, 'text/xml'), bad = doc.querySelector('parsererror');
    if (bad) throw new Error(T('Not valid XML: ') + bad.textContent.split('\n')[0]);
    const flat = text.replace(/>\s+</g, '><').trim();
    if (!indent) return flat;
    let depth = 0;
    return flat.replace(/></g, '>\n<').split('\n').map(l => {
      if (/^<\//.test(l)) depth--;
      const out = '  '.repeat(Math.max(0, depth)) + l;
      if (/^<[^!?/][^>]*[^/]>$|^<\w>$/.test(l) && !/<\//.test(l)) depth++;
      return out;
    }).join('\n');
  },

  cellView() {
    const c = Dock.cell;
    if (!c) return [el('p', { class: 'empty' }, T('Select a cell to see its full value here.'))];
    const v = c.value, isBlob = v instanceof Uint8Array;
    const kind = v === null ? 'NULL' : isBlob ? 'BLOB' : typeof v === 'bigint' ? 'INTEGER' : typeof v === 'number' ? 'REAL' : 'TEXT';
    const size = isBlob ? T`${v.length.toLocaleString('en')} bytes` : kind === 'TEXT' ? T`${[...v].length.toLocaleString('en')} characters` : '';
    const mode = Dock.mode === 'auto' ? Dock.modeOf(v) : Dock.mode, text = v === null ? '' : isBlob ? new TextDecoder().decode(v) : Database.text(v);
    let shown = text, problem = '';
    if (mode === 'hex' || mode === 'image') shown = SqlText.toHex(isBlob ? v : new TextEncoder().encode(text)).replace(/(..)(?=.)/g, '$1 ');
    try {
      if (v !== null && mode === 'json' && Dock.pretty) shown = JSON.stringify(JSON.parse(text), null, 2);
      if (v !== null && mode === 'xml' && Dock.pretty) shown = Dock.formatXml(text);
    } catch (e) { problem = e.message; }
    const input = el('textarea', { id: 'cellText', class: mode === 'text' ? '' : 'mono', value: mode === 'sql' ? '' : shown, readOnly: !c.apply, spellcheck: false, wrap: Dock.wrap ? 'soft' : 'off', dir: 'auto',
      placeholder: mode === 'sql' ? T("An SQL expression, for example: upper('abc') or 2 * 21") : v === null ? Prefs.nullText : '', 'aria-label': T('Cell value') });
    const read = () => {
      if (mode === 'hex' || mode === 'image') return SqlText.fromHex(input.value);
      if (mode === 'json') return JSON.stringify(JSON.parse(input.value));
      if (mode === 'xml') return Dock.formatXml(input.value, false);
      if (mode === 'sql') return App.db.query(`SELECT ${input.value}`).rows[0][0];
      return input.value;
    };
    const chars = isBlob && mode === 'hex' ? el('p', { class: 'mono ascii' }, Array.from(v.subarray(0, 2000), b => b > 31 && b < 127 ? String.fromCharCode(b) : '·').join('')) : null;
    const file = () => isBlob ? 'value.' + (Dock.imageType(v)?.split('/')[1].replace('svg+xml', 'svg') || (v[0] === 0x25 && v[1] === 0x50 && v[2] === 0x44 && v[3] === 0x46 ? 'pdf' : 'bin')) : 'value.' + (mode === 'json' || mode === 'xml' ? mode : 'txt');
    return [
      el('p', { class: 'cell-label' }, el('strong', {}, c.label), el('span', {}, [kind, size].filter(Boolean).join(', '))),
      el('div', { class: 'row' }, select([['auto', T`Automatic (${Dock.modeOf(v)})`], ['text', T('Text')], ['json', 'JSON'], ['xml', 'XML'], ['hex', T('Binary (hex)')], ['image', T('Picture')], ['sql', T('SQL expression')]], Dock.mode, m => { Dock.mode = m; Dock.show('cell'); }, { id: 'cellMode', 'aria-label': T('Mode') }),
        button(T('Wrap'), () => { Dock.wrap = !Dock.wrap; Dock.show('cell'); }, { 'aria-pressed': String(Dock.wrap) }), ['json', 'xml'].includes(mode) && button(T('Pretty'), () => { Dock.pretty = !Dock.pretty; Dock.show('cell'); }, { 'aria-pressed': String(Dock.pretty) })),
      isBlob ? Dock.image(v) : null, problem && el('p', { class: 'dialog-error' }, problem), input, chars,
      c.apply ? el('div', { class: 'row' },
        button(T('Apply'), () => attempt(() => c.apply(read())), { class: 'primary', title: 'Ctrl+Enter' }),
        button(T('Set NULL'), () => attempt(() => c.apply(null))),
        button(T('Load file'), async () => { const f = await Files.pick(''); if (f) attempt(() => c.apply(/\.(txt|json|xml|csv|sql|md|html?)$/i.test(f.name) ? new TextDecoder().decode(f.bytes) : f.bytes)); }))
        : el('p', { class: 'hint' }, T('This value is read-only.')),
      v !== null ? el('div', { class: 'row' }, button(T('Save value as file'), () => Files.saveSafely(file(), isBlob ? v : text)), button(T('Copy'), () => copyText(input.value)), mode === 'hex' && button(T('Copy hex and text'), () => copyText(Dock.hexDump(isBlob ? v : new TextEncoder().encode(text)))), window.desktop?.openCell && button(T('Open in another program'), () => Desktop.openCell(c, file(), isBlob ? v : text)), button(T('Print'), () => printNode(c.label, el('pre', {}, input.value)))) : null
    ].filter(Boolean);
  },

  /** Sixteen bytes per line: position, hexadecimal, text. */
  hexDump(bytes) {
    const lines = [];
    for (let at = 0; at < bytes.length; at += 16) {
      const part = Array.from(bytes.subarray(at, at + 16));
      lines.push(`${at.toString(16).padStart(8, '0')}  ${part.map(b => b.toString(16).padStart(2, '0')).join(' ').padEnd(47)}  ${part.map(b => b > 31 && b < 127 ? String.fromCharCode(b) : '.').join('')}`);
    }
    return lines.join('\n');
  },

  /** Recognises pictures by their first bytes. */
  imageType(b) {
    const starts = (...bytes) => bytes.every((x, i) => b[i] === x);
    return starts(0x89, 0x50, 0x4E, 0x47) ? 'image/png' : starts(0xFF, 0xD8, 0xFF) ? 'image/jpeg' : starts(0x47, 0x49, 0x46, 0x38) ? 'image/gif' : starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 ? 'image/webp' : starts(0x42, 0x4D) ? 'image/bmp' : null;
  },
  image(bytes) {
    const type = Dock.imageType(bytes);
    if (!type) return null;
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    return el('img', { src: url, alt: T('Picture stored in this cell'), onload: () => URL.revokeObjectURL(url) });
  },

  // ---------------------------------------------------------------- Plot

  plot: { x: '', ys: [], type: 'bar', shape: 'circle' },
  SERIES: ['--brick', '--blue', '--ochre', '--leaf', '--plum'],

  plotView() {
    const { columns, rows, all } = Dock.data, P = Dock.plot;
    const isNumber = i => rows.some(r => r[i] !== null) && rows.every(r => r[i] === null || typeof r[i] === 'bigint' || typeof r[i] === 'number');
    const numeric = columns.filter((_, i) => isNumber(i));
    if (!numeric.length) return [el('p', { class: 'empty' }, T('Open a table or run a query that has a number column to plot it.'))];
    if (!columns.includes(P.x)) P.x = columns[0];
    P.ys = P.ys.filter(y => numeric.includes(y));
    if (!P.ys.length) P.ys = [numeric.find(c => c !== P.x) || numeric[0]];
    const set = key => v => { P[key] = v; Dock.show('plot'); };
    const toggle = (name, on) => { P.ys = on ? [...P.ys, name].slice(-Dock.SERIES.length) : P.ys.filter(y => y !== name); Dock.show('plot'); };
    Dock.canvas = el('div', { class: 'plot' });
    return [
      el('div', { class: 'fields' }, field(T('X axis'), select(columns, P.x, set('x'), { id: 'plotX' })),
        field(T('Type'), select([['bar', T('Bars')], ['line', T('Line')], ['step', T('Steps')], ['point', T('Points')]], P.type, set('type'), { id: 'plotType' })),
        P.type === 'bar' ? null : field(T('Points'), select([['circle', T('Circles')], ['square', T('Squares')], ['none', T('None')]], P.shape, set('shape'), { id: 'plotShape' }))),
      el('fieldset', { class: 'series' }, el('legend', {}, T('Y axis (up to five)')), numeric.map(n => { const i = P.ys.indexOf(n), c = check(n, i >= 0, { onchange: e => toggle(n, e.target.checked) }); if (i >= 0) c.node.style.setProperty('--series', `var(${Dock.SERIES[i]})`); return c.node; })),
      Dock.canvas, el('p', { class: 'hint' }, T`Shows ${rows.length.toLocaleString('en')} rows.`),
      el('div', { class: 'row' }, all && button(T('Plot all rows'), () => attempt(() => { Dock.data = { columns, rows: all(), all: null }; Dock.show('plot'); })), button(T('Save as PNG'), () => Dock.savePicture(Dock.canvas.firstChild, 'plot', 'png')), button(T('Save as SVG'), () => Dock.savePicture(Dock.canvas.firstChild, 'plot', 'svg')))
    ];
  },

  svg(tag, attrs, text) {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (text !== undefined) n.textContent = text;
    return n;
  },
  /** Saves a drawing. Colors and fonts are copied into it, because the file has no style sheet. */
  async savePicture(svg, name, kind) {
    const copy = svg.cloneNode(true), from = [svg, ...svg.querySelectorAll('*')], to = [copy, ...copy.querySelectorAll('*')];
    from.forEach((n, i) => { const s = getComputedStyle(n); for (const p of ['fill', 'stroke', 'stroke-width', 'font-size', 'font-weight', 'font-family', 'text-anchor']) to[i].style.setProperty(p, s.getPropertyValue(p)); });
    const back = getComputedStyle($('#dock')).backgroundColor, W = +svg.getAttribute('width'), H = +svg.getAttribute('height');
    copy.style.background = back; copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const text = new XMLSerializer().serializeToString(copy);
    if (kind === 'svg') { Files.saveSafely(name + '.svg', text); return; }
    const img = new Image(), canvas = el('canvas', { width: W * 2, height: H * 2 }), g = canvas.getContext('2d');
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
    try { await img.decode(); } catch { toast(T('The picture could not be made. Try SVG.'), true); return; }
    g.fillStyle = back; g.fillRect(0, 0, W * 2, H * 2); g.drawImage(img, 0, 0, W * 2, H * 2);
    canvas.toBlob(b => Files.saveSafely(name + '.png', b));
  },

  /** Draws the chart as SVG. Text on the X axis is spaced evenly, numbers are placed by value. */
  draw() {
    if (!Dock.canvas?.isConnected) return;
    const { columns, rows } = Dock.data, { x, ys, type, shape } = Dock.plot, s = Dock.svg, xi = columns.indexOf(x);
    const byValue = type !== 'bar' && rows.every(r => typeof r[xi] === 'bigint' || typeof r[xi] === 'number');
    const xOf = (r, i) => byValue ? Number(r[xi]) : i;
    const series = ys.map(y => { const yi = columns.indexOf(y); const p = rows.map((r, i) => ({ label: Database.text(r[xi]), x: xOf(r, i), y: r[yi] === null ? null : Number(r[yi]) })).filter(q => q.y !== null); return { name: y, points: byValue && type !== 'point' ? p.sort((a, b) => a.x - b.x) : p }; });
    const points = series.flatMap(q => q.points);
    const W = Math.max(240, Dock.canvas.clientWidth), H = 260, m = { l: 52, r: 10, t: 12, b: 34 };
    const max = a => a.reduce((p, c) => Math.max(p, c), -Infinity), min = a => a.reduce((p, c) => Math.min(p, c), Infinity);
    const yv = points.map(p => p.y), xv = points.map(p => p.x);
    const ticks = Dock.ticks(type === 'bar' ? Math.min(0, min(yv)) : min(yv), type === 'bar' ? Math.max(0, max(yv)) : max(yv));
    const y0 = ticks[0], y1 = ticks.at(-1), pad = byValue ? 0 : 0.5, x0 = min(xv) - pad, x1 = max(xv) + pad;
    const X = v => m.l + (x1 === x0 ? 0.5 : (v - x0) / (x1 - x0)) * (W - m.l - m.r), Y = v => H - m.b - (v - y0) / (y1 - y0) * (H - m.t - m.b);
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${ys.join(', ')} by ${x}` });
    const short = t => t.length > 12 ? t.slice(0, 11) + '…' : t;
    const num = v => Math.abs(v) >= 1e6 || (v && Math.abs(v) < 1e-3) ? v.toExponential(1) : String(+v.toFixed(6));
    for (const t of ticks) svg.append(s('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: 'gridline' }), s('text', { x: m.l - 6, y: Y(t) + 4, 'text-anchor': 'end' }, num(t)));
    const labels = byValue ? [x0, (x0 + x1) / 2, x1].map(v => ({ x: v, label: num(v) })) : rows.map((r, i) => ({ x: i, label: Database.text(r[xi]) })).filter((_, i) => i % Math.ceil(rows.length / Math.max(1, Math.floor((W - m.l) / 90))) === 0);
    labels.forEach((p, i) => svg.append(s('text', { x: X(p.x), y: H - m.b + 18, 'text-anchor': byValue && x1 !== x0 ? ['start', 'middle', 'end'][i] : 'middle' }, short(p.label))));
    const slot = (W - m.l - m.r) / Math.max(1, rows.length), group = slot > 4 ? Math.min(40 * ys.length, slot - 2) : slot, bar = group / ys.length;
    series.forEach((q, k) => {
      const color = `var(${Dock.SERIES[k]})`;
      if (type === 'line' || type === 'step') {
        const path = q.points.map((p, i) => (i ? (type === 'step' ? `H${X(p.x)}V${Y(p.y)}` : `L${X(p.x)},${Y(p.y)}`) : `M${X(p.x)},${Y(p.y)}`)).join('');
        svg.append(s('path', { d: path, class: 'line', style: `stroke:${color}` }));
      }
      for (const p of q.points) {
        const r = type !== 'point' && q.points.length > 60 ? 1.5 : 3.5;
        if (type !== 'bar' && shape === 'none') continue;
        const mark = type === 'bar' ? s('rect', { x: X(p.x) - group / 2 + k * bar, width: Math.max(0.5, bar), y: Math.min(Y(p.y), Y(0)), height: Math.abs(Y(p.y) - Y(0)), class: 'bar', style: `fill:${color}` })
          : shape === 'square' ? s('rect', { x: X(p.x) - r, y: Y(p.y) - r, width: 2 * r, height: 2 * r, class: 'point', style: `fill:${color}` }) : s('circle', { cx: X(p.x), cy: Y(p.y), r, class: 'point', style: `fill:${color}` });
        mark.append(s('title', {}, `${x}: ${p.label}\n${q.name}: ${p.y}`));
        svg.append(mark);
      }
    });
    Dock.canvas.replaceChildren(svg);
  },

  /** Round axis values that enclose lo and hi. */
  ticks(lo, hi) {
    if (!isFinite(lo) || !isFinite(hi)) return [0, 1];
    if (lo === hi) { lo -= 1; hi += 1; }
    const raw = (hi - lo) / 4, power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].find(f => f * power >= raw) * power, out = [];
    const first = Math.floor(lo / step), last = Math.ceil(hi / step);
    for (let i = first; i <= last; i++) out.push(i * step);
    return out;
  },

  // ---------------------------------------------------------------- SQL Log

  logFilter: 'all',
  logView() {
    Dock.list = el('ol', { class: 'log' });
    App.db.log.forEach(Dock.addLog);
    return [el('div', { class: 'row' },
      select([['all', T('All SQL')], ['user', T('Typed by you')], ['app', T('Sent by LiteBench')], ['error', T('Errors')]], Dock.logFilter, v => { Dock.logFilter = v; Dock.show('log'); }, { 'aria-label': T('Show'), id: 'logFilter' }),
      button(T('Clear'), () => { App.db.log.length = 0; Dock.show('log'); }), button(T('Save'), () => Files.saveSafely('log.sql', App.db.log.map(l => `-- ${l.time.toISOString()} ${l.who}\n${l.sql};\n`).join('\n')))), Dock.list];
  },
  addLog(entry) {
    if (Dock.current !== 'log' || !Dock.list || (Dock.logFilter !== 'all' && Dock.logFilter !== entry.who)) return;
    Dock.list.prepend(el('li', {}, el('time', {}, entry.time.toLocaleTimeString('en-GB')), sqlBlock(entry.sql)));
  },

  // ---------------------------------------------------------------- Schema

  /** Names to click or drag into the SQL editor. */
  schemaView() {
    const how = select([['name', T('Name')], ['full', T('table.column')], ['select', T('SELECT statement')], ['insert', T('INSERT statement')]], Dock.insertAs || 'name', v => { Dock.insertAs = v; Dock.show('schema'); }, { id: 'insertAs' });
    const text = (table, column) => {
      const kind = Dock.insertAs || 'name', t = Database.table(table), plain = n => /^[A-Za-z_]\w*$/.test(n) && !SqlText.KEYWORDS.has(n.toUpperCase()) ? n : SqlText.ident(n);
      const cols = column ? [column] : App.db.describe(table).columns.filter(c => !c.generated).map(c => c.name);
      if (kind === 'select') return `SELECT ${cols.map(plain).join(', ')}\nFROM ${t};\n`;
      if (kind === 'insert') return `INSERT INTO ${t} (${cols.map(plain).join(', ')})\nVALUES (${cols.map(() => '?').join(', ')});\n`;
      const [schema, name] = Database.split(table), full = (schema === 'main' ? '' : schema + '.') + plain(name);
      return column ? (kind === 'full' ? `${full}.${plain(column)}` : plain(column)) : full;
    };
    const item = (table, column, label) => button(label, () => { if (App.tab !== Execute) App.show(Execute); Execute.insert(text(table, column)); }, { class: 'plain', draggable: true, ondragstart: e => e.dataTransfer.setData('text/plain', text(table, column)) });
    return [field(T('Click or drag inserts'), how), el('div', { class: 'schema' }, App.db.tableNames().map(t => {
      let columns = [];
      try { columns = App.db.describe(t).columns; } catch { /* a broken view */ }
      return el('details', {}, el('summary', {}, item(t, null, Database.label(t))), columns.map(c => el('div', {}, item(t, c.name, c.name), el('small', {}, c.type))));
    }))];
  },

  // ---------------------------------------------------------------- History

  historyView() {
    const { steps, undone, merged, pending, unsaved } = App.db;
    const time = t => t.toLocaleTimeString('en-GB');
    return [
      el('div', { class: 'row' }, button(T('Undo'), () => App.undo(), { disabled: !steps.length }), button(T('Redo'), () => App.redo(), { disabled: !undone.length }), button(T('Review Changes'), () => { App.show(Tools); Tools.open('review'); }, { disabled: !pending })),
      steps.length || undone.length ? el('p', { class: 'hint' }, T('Click a step to go back to that point.')) : el('p', { class: 'empty' }, unsaved ? T('All changes are written in memory. Save the file to keep them.') : T('Nothing has been changed since the last Write Changes.')),
      el('ol', { class: 'steps' }, [...undone].map((s, i) => el('li', { class: 'undone' }, button(s.label, () => App.redo(undone.length - i), { class: 'plain' }), el('time', {}, T('undone')))),
        steps.map((s, i) => el('li', { class: i === steps.length - 1 ? 'now' : '' }, button(s.label, () => App.undo(steps.length - 1 - i), { class: 'plain' }), el('time', {}, time(s.time)))).reverse(),
        merged ? el('li', {}, T('Older steps can only be reverted together.')) : null)
    ];
  }
};
