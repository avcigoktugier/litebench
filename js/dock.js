/* dock.js - the side panel: Edit Cell, Plot, SQL Log. */
const Dock = {
  current: 'cell',
  cell: null,                          // {value, label, apply} - apply is null for read-only cells
  data: { columns: [], rows: [] },     // what Plot draws: the rows of the visible grid

  init() {
    Dock.body = el('div', { class: 'dock-body' });
    Dock.tabs = el('div', { class: 'dock-tabs', role: 'tablist', 'aria-label': 'Side panel' },
      [['cell', 'Edit Cell'], ['plot', 'Plot'], ['log', 'SQL Log']].map(([id, label]) =>
        button(label, () => Dock.show(id), { role: 'tab', id: 'dock-' + id })));
    $('#dock').replaceChildren(Dock.tabs, Dock.body);
    new ResizeObserver(() => { if (Dock.current === 'plot') Dock.draw(); }).observe($('#dock'));
    Dock.show('cell');
  },

  show(id) {
    Dock.current = id;
    for (const b of Dock.tabs.children) b.setAttribute('aria-selected', String(b.id === 'dock-' + id));
    Dock.body.replaceChildren(...{ cell: Dock.cellView, plot: Dock.plotView, log: Dock.logView }[id]());
    if (id === 'plot') Dock.draw();
  },

  setCell(cell) { Dock.cell = cell; if (Dock.current === 'cell') Dock.show('cell'); },
  setData(columns, rows) { Dock.data = { columns, rows }; if (Dock.current === 'plot') Dock.show('plot'); },

  // ---------------------------------------------------------------- Edit Cell

  cellView() {
    const c = Dock.cell;
    if (!c) return [el('p', { class: 'empty' }, 'Select a cell to see its full value here.')];
    const isBlob = c.value instanceof Uint8Array;
    const kind = c.value === null ? 'NULL' : isBlob ? 'BLOB' : typeof c.value === 'bigint' ? 'INTEGER' : typeof c.value === 'number' ? 'REAL' : 'TEXT';
    const size = isBlob ? `${c.value.length.toLocaleString('en')} bytes` : kind === 'TEXT' ? `${[...c.value].length.toLocaleString('en')} characters` : '';
    const shown = isBlob ? SqlText.toHex(c.value).replace(/(..)(?=.)/g, '$1 ') : c.value === null ? '' : Database.text(c.value);
    const input = el('textarea', { id: 'cellText', class: isBlob ? 'mono' : '', value: shown, readOnly: !c.apply, spellcheck: false,
      placeholder: c.value === null ? 'NULL' : '', 'aria-label': 'Cell value' });
    const mode = select([['text', 'Text'], ['hex', 'Binary (hex)']], isBlob ? 'hex' : 'text', null, { id: 'cellMode', disabled: !c.apply });
    const read = () => mode.value === 'hex' ? SqlText.fromHex(input.value) : input.value;
    return [
      el('p', { class: 'cell-label' }, el('strong', {}, c.label), el('span', {}, [kind, size].filter(Boolean).join(', '))),
      isBlob ? Dock.image(c.value) : null, input,
      c.apply ? el('div', { class: 'row' }, mode,
        button('Apply', () => attempt(() => c.apply(read())), { class: 'primary' }),
        button('Set NULL', () => attempt(() => c.apply(null))),
        button('Load file', async () => { const f = await Files.pick(''); if (f) attempt(() => c.apply(f.bytes)); }))
        : el('p', { class: 'hint' }, 'This value is read-only.'),
      c.value !== null ? el('div', { class: 'row' }, button('Save value as file', () =>
        Files.save(isBlob ? 'value.' + (Dock.imageType(c.value)?.split('/')[1] || 'bin') : 'value.txt', c.value instanceof Uint8Array ? c.value : Database.text(c.value)).catch(e => toast(e.message, true)))) : null
    ].filter(Boolean);
  },

  /** Recognises pictures by their first bytes. */
  imageType(b) {
    const starts = (...bytes) => bytes.every((x, i) => b[i] === x);
    return starts(0x89, 0x50, 0x4E, 0x47) ? 'image/png' : starts(0xFF, 0xD8, 0xFF) ? 'image/jpeg' : starts(0x47, 0x49, 0x46, 0x38) ? 'image/gif' : null;
  },
  image(bytes) {
    const type = Dock.imageType(bytes);
    if (!type) return null;
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    return el('img', { src: url, alt: 'Picture stored in this cell', onload: () => URL.revokeObjectURL(url) });
  },

  // ---------------------------------------------------------------- Plot

  plot: { x: '', y: '', type: 'bar' },

  plotView() {
    const { columns, rows } = Dock.data;
    const isNumber = i => rows.some(r => r[i] !== null) && rows.every(r => r[i] === null || typeof r[i] === 'bigint' || typeof r[i] === 'number');
    const numeric = columns.filter((_, i) => isNumber(i));
    if (!numeric.length) return [el('p', { class: 'empty' }, 'Open a table or run a query that has a number column to plot it.')];
    if (!columns.includes(Dock.plot.x)) Dock.plot.x = columns[0];
    if (!numeric.includes(Dock.plot.y)) Dock.plot.y = numeric.find(c => c !== Dock.plot.x) || numeric[0];
    const set = key => v => { Dock.plot[key] = v; Dock.draw(); };
    Dock.canvas = el('div', { class: 'plot' });
    return [
      el('div', { class: 'fields' }, field('X axis', select(columns, Dock.plot.x, set('x'), { id: 'plotX' })),
        field('Y axis', select(numeric, Dock.plot.y, set('y'), { id: 'plotY' })),
        field('Type', select([['bar', 'Bars'], ['line', 'Line'], ['point', 'Points']], Dock.plot.type, set('type'), { id: 'plotType' }))),
      Dock.canvas, el('p', { class: 'hint' }, `Shows the ${rows.length.toLocaleString('en')} rows that are visible in the grid.`)
    ];
  },

  /** Draws the chart as SVG. Text on the X axis is spaced evenly, numbers are placed by value. */
  draw() {
    if (!Dock.canvas?.isConnected) return;
    const { columns, rows } = Dock.data, { x, y, type } = Dock.plot;
    const xi = columns.indexOf(x), yi = columns.indexOf(y);
    const points = rows.filter(r => r[yi] !== null).map(r => ({ label: Database.text(r[xi]), xv: r[xi], y: Number(r[yi]) }));
    const byValue = type !== 'bar' && points.every(p => typeof p.xv === 'bigint' || typeof p.xv === 'number');
    points.forEach((p, i) => { p.x = byValue ? Number(p.xv) : i; });
    if (byValue && type === 'line') points.sort((a, b) => a.x - b.x);

    const W = Math.max(240, Dock.canvas.clientWidth), H = 260, m = { l: 52, r: 10, t: 12, b: 34 };
    const ys = points.map(p => p.y), xs = points.map(p => p.x);
    const max = a => a.reduce((p, c) => Math.max(p, c), -Infinity), min = a => -max(a.map(v => -v));
    const ticks = Dock.ticks(type === 'bar' ? Math.min(0, min(ys)) : min(ys), type === 'bar' ? Math.max(0, max(ys)) : max(ys));
    const y0 = ticks[0], y1 = ticks.at(-1);
    const pad = byValue ? 0 : 0.5, x0 = min(xs) - pad, x1 = max(xs) + pad;
    const X = v => m.l + (x1 === x0 ? 0.5 : (v - x0) / (x1 - x0)) * (W - m.l - m.r);
    const Y = v => H - m.b - (v - y0) / (y1 - y0) * (H - m.t - m.b);

    const s = (tag, attrs, text) => {
      const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const k in attrs) n.setAttribute(k, attrs[k]);
      if (text !== undefined) n.textContent = text;
      return n;
    };
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${y} by ${x}` });
    const short = t => t.length > 12 ? t.slice(0, 11) + '…' : t;
    const num = v => Math.abs(v) >= 1e6 || (v && Math.abs(v) < 1e-3) ? v.toExponential(1) : String(+v.toFixed(6));
    for (const t of ticks) svg.append(s('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: 'gridline' }), s('text', { x: m.l - 6, y: Y(t) + 4, 'text-anchor': 'end' }, num(t)));
    const shown = byValue ? [x0, (x0 + x1) / 2, x1].map(v => ({ x: v, label: num(v) }))
      : points.filter((_, i) => i % Math.ceil(points.length / Math.max(1, Math.floor((W - m.l) / 90))) === 0);
    shown.forEach((p, i) => svg.append(s('text', { x: X(p.x), y: H - m.b + 18, 'text-anchor': byValue && x1 !== x0 ? ['start', 'middle', 'end'][i] : 'middle' }, short(p.label))));

    if (type === 'line') svg.append(s('polyline', { points: points.map(p => `${X(p.x)},${Y(p.y)}`).join(' '), class: 'line' }));
    const slot = (W - m.l - m.r) / Math.max(1, points.length), bar = slot > 4 ? Math.min(40, slot - 2) : slot;
    for (const p of points) {
      const mark = type === 'bar'
        ? s('rect', { x: X(p.x) - bar / 2, width: bar, y: Math.min(Y(p.y), Y(0)), height: Math.abs(Y(p.y) - Y(0)), class: 'bar' })
        : s('circle', { cx: X(p.x), cy: Y(p.y), r: type === 'line' && points.length > 60 ? 1.5 : 3.5, class: 'point' });
      mark.append(s('title', {}, `${x}: ${p.label}\n${y}: ${p.y}`));
      svg.append(mark);
    }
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
      select([['all', 'All SQL'], ['user', 'Typed by you'], ['app', 'Sent by LiteBench']], Dock.logFilter, v => { Dock.logFilter = v; Dock.show('log'); }, { 'aria-label': 'Show', id: 'logFilter' }),
      button('Clear', () => { App.db.log.length = 0; Dock.show('log'); })), Dock.list];
  },
  addLog(entry) {
    if (Dock.current !== 'log' || !Dock.list || (Dock.logFilter !== 'all' && Dock.logFilter !== entry.who)) return;
    Dock.list.prepend(el('li', {}, el('time', {}, entry.time.toLocaleTimeString('en-GB')), sqlBlock(entry.sql)));
  }
};
