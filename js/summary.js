/* summary.js - what one column of the grid contains: counts, range, distribution, most frequent values.
   The first half is the model and runs in Node; the second half is the panel. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined' && !globalThis.Database) globalThis.Database = require('./database.js');
const Summary = {
  SLICE: 20000,                  // rows read by one query: short enough to keep the page alive in between
  KEEP: 2000000,                 // different values that are remembered; beyond that some figures are left out
  KEEP_CHARS: 1e8,
  BARS: 12,
  DATE: /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/,

  /**
   * Reads the column and resolves to its summary, or to null when stopped() became true.
   * One GROUP BY over a million rows would block the page for a second, and a second thread would need a copy of the file and
   * could not see pending changes. So the table is read in slices of its key, and the groups are added up here.
   * ask(sql, params) runs a query; the panel replaces it for large views, which have no key to slice by.
   */
  async read(db, table, column, { filters = {}, anywhere = '', progress = () => {}, stopped = () => false, ask = (sql, params) => db.query(sql, params, { log: false }).rows } = {}) {
    const info = db.describe(table), from = Database.table(table), name = SqlText.ident(column), { key } = info;
    if (!info.columns.some(c => c.name === column)) throw new Error(T`There is no column ${column}.`);
    const { where, params } = Summary.where(db, info, { filters, anywhere });
    const total = key.length ? Number(db.value(`SELECT count(*) FROM ${from}`)) : 0;
    const row = x => key.length > 1 ? `(${x.join(', ')})` : x[0];
    const all = Summary.collector();
    let last = null, done = 0, grouped = true, rested = Date.now();
    for (;;) {
      const after = last ? `${row(key)} > ${row(last)}` : '';
      const end = done + Summary.SLICE < total ? db.query(`SELECT ${key.join(', ')} FROM ${from}${after && ' WHERE ' + after} ORDER BY ${key.join(', ')} LIMIT 1 OFFSET ${Summary.SLICE - 1}`, [], { log: false }).rows[0]?.map(SqlText.literal) : null;
      const range = [after, end && `${row(key)} <= ${row(end)}`].filter(Boolean).join(' AND ');
      // A BLOB is represented by its size, so its content is never loaded. CASE also drops the collation: A and a are two values.
      const rows = await ask(`SELECT CASE typeof(${name}) WHEN 'blob' THEN length(${name}) ELSE ${name} END, typeof(${name}) = 'blob', ${grouped ? 'count(*)' : '1'} FROM ${from}${where}${range && (where ? ' AND ' : ' WHERE ') + range}${grouped ? ' GROUP BY 1, 2' : ''}`, params);
      if (stopped()) return null;
      for (const [v, blob, n] of rows) all.add(v, Number(blob), Number(n));
      if (!end) break;
      grouped = rows.length < Summary.SLICE / 2;                // grouping values that are all different is wasted work
      last = end; done += Summary.SLICE;
      if (Date.now() - rested > 40) {
        progress(done / total);
        await new Promise(r => setTimeout(r));
        if (stopped()) return null;
        rested = Date.now();
      }
    }
    return all.result();
  },

  where: (db, info, options) => Database.conditions(info, { ...options, sort: [], matchCase: !db.value("SELECT 'a' LIKE 'A'") }),

  /**
   * Adds up groups of equal values. 1 and 1.0 are the same value, so both are counted under the Number 1; `reals` remembers
   * whole numbers that were only seen as REAL, to show them as 1.0. Integers that a Number cannot hold stay BigInt, in `big`.
   */
  collector() {
    const nums = new Map(), big = new Map(), texts = new Map(), reals = new Set();
    const s = { rows: 0, nulls: 0, empty: 0, capped: false }, blob = { n: 0, min: Infinity, max: 0, bytes: 0 };
    const text = { n: 0, min: Infinity, max: 0 }, date = { n: 0, min: null, max: null, short: false, long: false, months: new Map() }, lost = { n: 0, sum: 0, min: Infinity, max: -Infinity };
    let chars = 0;
    return {
      add(v, isBlob, n) {
        s.rows += n;
        if (v === null) { s.nulls += n; return; }
        if (isBlob) { v = Number(v); blob.n += n; blob.bytes += v * n; blob.min = Math.min(blob.min, v); blob.max = Math.max(blob.max, v); return; }
        if (v === '') { s.empty += n; return; }
        let map = typeof v === 'string' ? texts : nums, whole = false;
        if (typeof v === 'bigint') { const x = Number(v); if (Number.isSafeInteger(x)) { v = x; whole = true; } else map = big; }
        const old = map.get(v);
        if (map === nums) { if (whole) reals.delete(v); else if (old === undefined && Number.isInteger(v)) reals.add(v); }
        if (old !== undefined) map.set(v, old + n);
        else if (nums.size + big.size + texts.size < Summary.KEEP && chars < Summary.KEEP_CHARS) { map.set(v, n); if (map === texts) chars += v.length; }
        else {                                                    // too many to remember: only the figures that need no list
          s.capped = true;
          if (map === texts) Summary.measure(v, n, text, date);
          else { lost.n += n; lost.sum += Number(v) * n; if (v < lost.min) lost.min = v; if (v > lost.max) lost.max = v; }
        }
      },
      result() {
        // A REAL of 2^60 may equal an integer in `big`
        for (const [v, n] of big.size ? nums : []) if (reals.has(v) && big.has(BigInt(v))) { big.set(BigInt(v), big.get(BigInt(v)) + n); nums.delete(v); }
        const kept = v => typeof v === 'number' && Number.isInteger(v) && !reals.has(v) ? BigInt(v) : v;     // the value as SQLite returned it
        s.distinct = nums.size + big.size + texts.size + (s.empty ? 1 : 0);
        s.numbers = Summary.numbers(nums, big, kept, lost);
        for (const [v, n] of texts) Summary.measure(v, n, text, date);
        s.text = text.n ? text : null;
        s.dates = date.n ? { ...date, ...Summary.periods(date) } : null;
        s.blobs = blob.n ? blob : null;
        s.parts = [['numbers', s.numbers], ['dates', s.dates], ['text', s.text], ['BLOBs', s.blobs]].filter(p => p[1]).map(([kind, p]) => ({ kind, n: p.n }));
        s.top = Summary.top([nums, big, texts], s.empty).map(t => ({ value: kept(t.value), n: t.n }));
        return s;
      }
    };
  },

  less: (a, b) => a < b ? -1 : a > b ? 1 : 0,

  /** The ten most frequent values; equally frequent ones in their natural order. */
  top(maps, empty) {
    const best = empty ? [{ value: '', n: empty }] : [], rank = v => typeof v === 'string' ? 1 : 0;
    const order = (a, b) => b.n - a.n || rank(a.value) - rank(b.value) || Summary.less(a.value, b.value);
    for (const map of maps) for (const [value, n] of map) {
      if (best.length === 10 && order(best[9], { value, n }) <= 0) continue;
      best.push({ value, n }); best.sort(order); best.length = Math.min(best.length, 10);
    }
    return best;
  },

  numbers(nums, big, kept, lost) {
    if (!nums.size && !big.size && !lost.n) return null;
    let list, i = 0, n = 0, sum = 0, whole = !big.size;
    if (big.size) list = [...nums.keys(), ...big.keys()].sort(Summary.less);
    else { list = new Float64Array(nums.size); for (const v of nums.keys()) list[i++] = v; list.sort(); }      // sorts a million in 0.1 seconds
    const counts = new Float64Array(list.length);
    for (i = 0; i < list.length; i++) {
      const v = list[i], k = counts[i] = (typeof v === 'number' ? nums : big).get(v);
      n += k; sum += Number(v) * k;
      if (whole && !(Number.isInteger(v) && typeof kept(v) === 'bigint')) whole = false;
    }
    const out = { n: n + lost.n, min: kept(list[0]), max: kept(list.at(-1)), avg: (sum + lost.sum) / (n + lost.n), median: null, bars: [] };
    if (lost.n) { if (!(out.min <= lost.min)) out.min = kept(lost.min); if (!(out.max >= lost.max)) out.max = kept(lost.max); return out; }
    const at = position => { let i = -1, seen = 0; while (seen <= position) seen += counts[++i]; return list[i]; };
    const a = at(Math.floor((n - 1) / 2)), b = n % 2 ? a : at(n / 2);
    out.median = a === b ? kept(a) : (Number(a) + Number(b)) / 2;
    const low = Number(out.min), span = Number(out.max) - low;
    if (!(span > 0 && Number.isFinite(span))) return out;
    // Bars of a round width: 1, 2 or 5 times a power of ten
    const power = 10 ** Math.floor(Math.log10(span / Summary.BARS));
    let step = power * [1, 2, 5, 10].find(m => span / (m * power) <= Summary.BARS);
    if (whole) step = Math.max(1, step);
    const first = Math.floor(low / step), bars = new Map();
    for (i = 0; i < list.length; i++) {
      const v = list[i], at = Math.floor(Number(v) / step) - first, bar = bars.get(at);
      if (bar) { bar.n += counts[i]; bar.to = v; } else bars.set(at, { n: counts[i], from: v, to: v });
    }
    // Both ends of a range filter are included, so a bar ends at a value that is really there, or at the last whole number.
    out.bars = Array.from({ length: Math.max(...bars.keys()) + 1 }, (_, i) => {
      const bar = bars.get(i), begin = Math.round((first + i) * step);
      if (whole) return { n: bar?.n || 0, from: BigInt(Math.max(begin, low)), to: BigInt(Math.min(begin + step - 1, Number(out.max))) };
      return bar ? { n: bar.n, from: kept(bar.from), to: kept(bar.to) } : { n: 0, from: (first + i) * step, to: (first + i + 1) * step };
    });
    return out;
  },

  /** Text that is a date in ISO form counts for its month, all other text for its length. */
  measure(v, n, text, date) {
    if (v.length > 9 && Summary.DATE.test(v)) {
      date.n += n;
      if (date.min === null || v < date.min) date.min = v;
      if (date.max === null || v > date.max) date.max = v;
      if (v.length > 10) date.long = true; else date.short = true;
      const month = v.slice(0, 7); date.months.set(month, (date.months.get(month) || 0) + n);
    } else {
      const length = /[\ud800-\udbff]/.test(v) ? [...v].length : v.length;
      text.n += n; text.min = Math.min(text.min, length); text.max = Math.max(text.max, length);
    }
  },

  /** Bars for dates: per month up to two years, otherwise per year or per several years. */
  periods({ min, max, months, short, long }) {
    const number = m => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1, pad = (v, l) => String(v).padStart(l, '0');
    const a = number(min), b = number(max), years = Math.floor(b / 12) - Math.floor(a / 12) + 1;
    const each = b - a < 24 ? 1 : 12 * ([1, 2, 5, 10, 20, 50, 100, 200, 500].find(y => years / y <= 24) || 1000), start = Math.floor(a / each);
    const bars = Array.from({ length: Math.floor(b / each) - start + 1 }, (_, i) => {
      const from = (start + i) * each, to = from + each - 1, y = m => pad(Math.floor(m / 12), 4), ym = m => `${y(m)}-${pad(m % 12 + 1, 2)}`;
      return { n: 0, from: each === 1 ? ym(from) : y(from), to: each === 1 ? ym(to) : y(to), first: ym(from), last: ym(to), next: ym(to + 1), short, long };
    });
    for (const [m, n] of months) bars[Math.floor(number(m) / each) - start].n += n;
    return { bars, unit: each === 1 ? T('month') : each === 12 ? T('year') : T`${each / 12} years` };
  },

  // ---------------------------------------------------------------- from a value to the text of a filter

  /** A number without exponent, because ranges in the filter language know only digits and a point. */
  plain(v) {
    if (typeof v === 'bigint') return String(v);
    if (!Number.isFinite(v)) return null;
    if (!/e/.test(String(v))) return String(v);
    if (Number.isInteger(v)) return String(BigInt(v));
    for (let d = 1; d <= 100; d++) { const s = v.toFixed(d); if (Number(s) === v) return s; }
    return null;
  },

  /**
   * What selecting a value or a bar means: possible filter texts, best first, and the condition they must be equal to.
   * =x is not always right: it cuts leading spaces, reads NULL as empty, and in a column without a type takes '5' for the number 5.
   */
  choice(column, item, kind = 'value') {
    const name = SqlText.ident(column), number = `typeof(${name}) IN ('integer', 'real')`, text = `typeof(${name}) = 'text'`;
    if (kind === 'numbers') {
      const [a, b] = [Summary.plain(item.from), Summary.plain(item.to)];
      return { texts: a === null || b === null ? [] : [`${a}~${b}`], sql: `${number} AND ${name} BETWEEN ${SqlText.literal(item.from)} AND ${SqlText.literal(item.to)}`, params: [] };
    }
    if (kind === 'dates') {
      const [y, m] = item.last.split('-').map(Number), day = m === 2 ? (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
      const texts = [];
      if (!item.long) texts.push(`${item.first}-01~${item.last}-${day}`);
      else if (!item.short) texts.push(`${item.first}-01~${item.next}-01`);       // 31 January 10:00 comes after 31 January
      if (item.from === item.to) texts.push(`/^${item.from}-/`);
      texts.push(`${item.first}-01~${item.last}-99`);
      return { texts, sql: `${text} AND substr(${name}, 1, 7) BETWEEN ? AND ? AND ${name} REGEXP ?`, params: [item.first, item.last, Summary.DATE.source] };
    }
    const v = item.value;
    if (v === null) return { texts: ['=NULL'], sql: `${name} IS NULL`, params: [] };
    if (typeof v !== 'string') return { texts: [...new Set(['=' + Database.text(v), '=' + SqlText.literal(v)])], sql: `${number} AND ${name} = ${SqlText.literal(v)}`, params: [] };
    const pattern = `/^${v.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}$/`;
    return { texts: /[\r\n]/.test(v) ? [pattern, '=' + v] : ['=' + v, pattern], sql: `${text} AND ${name} COLLATE BINARY = ?`, params: [v] };
  },

  /** The first filter text that selects exactly the rows meant, tried on the table itself. null when the filter language has none. */
  filterFor(db, table, column, choice) {
    const c = db.describe(table).columns.find(x => x.name === column), matchCase = !db.value("SELECT 'a' LIKE 'A'");
    return choice.texts.find(text => {
      const f = Database.filter(c, text, matchCase);
      return !db.value(`SELECT EXISTS (SELECT 1 FROM ${Database.table(table)} WHERE coalesce(${f.sql}, 0) <> coalesce(${choice.sql}, 0))`, [...f.params, ...choice.params]);
    }) ?? null;
  },

  // ---------------------------------------------------------------- the panel

  column: null, whole: false,
  picked: null,                  // {table, column, key, text, before}: the filter set from here, and the one it replaced
  result: null, resultKey: '', run: 0, busy: null, problem: '',

  /** Opens the panel for a column of the table in Browse Data. */
  open(column) {
    if (Summary.column !== column) Summary.whole = false;
    Summary.column = column;
    Look.setPanel(true); Dock.show('summary');
    $('#summaryColumn')?.focus({ preventScroll: true });
    // On a narrow screen the panel is a sheet over the lower half: bring the table into the upper half.
    if (matchMedia('(max-width: 860px)').matches) Browse.grid.node.scrollIntoView({ block: 'start' });
  },
  close() {
    const button = [...document.querySelectorAll('.summary-button')].find(b => b.dataset.column === Summary.column);
    Summary.stop(); Summary.resultKey = '';
    Dock.show('cell');
    button?.focus();
  },

  stop() { Summary.run++; if (Summary.busy?.worker) Runner.stop(); Summary.busy = null; },

  /** The filters that decide which rows are counted. The one set from the panel is left out, so that the other values stay in reach. */
  scope() {
    const { filters, anywhere } = Browse.s, name = Summary.column, p = Summary.picked;
    const mine = p && p.table === Browse.table && p.column === name && p.text === filters[name];
    const used = Object.fromEntries(Object.entries({ ...filters, [name]: mine ? p.before : filters[name] }).filter(([, text]) => text).sort());
    const active = !!anywhere || Object.keys(used).length > 0;
    return { mine, active, options: Summary.whole || !active ? { filters: {}, anywhere: '' } : { filters: used, anywhere } };
  },

  /** Called by the side panel, also after every change of the grid. Reads the column again only when the rows may differ. */
  view() {
    if (App.tab !== Browse || !Browse.page) { Summary.stop(); Summary.resultKey = ''; Summary.node = null; return [el('p', { class: 'empty' }, T('Open a table in Browse Data to see what its columns contain.'))]; }
    const { db } = App, { info } = Browse.page;
    if (!info.columns.some(c => c.name === Summary.column)) { Summary.stop(); Summary.resultKey = ''; Summary.node = null; return [el('p', { class: 'empty' }, T('Press the small chart in a column title to see what the column contains.'))]; }
    const { options } = Summary.scope();
    const key = JSON.stringify([db.name, Browse.table, Summary.column, options, db.fingerprint(), db.pending, db.steps.length, db.undone.length]);
    if (key !== Summary.resultKey || db !== Summary.db) { if (db !== Summary.db) Summary.result = null; Summary.resultKey = key; Summary.db = db; Summary.start(options); }
    Summary.node = el('div', { class: 'summary', role: 'region', 'aria-label': T('Column summary'), onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); Summary.close(); } } });
    Summary.draw();
    return [Summary.node];
  },

  async start(options) {
    Summary.stop();
    const run = Summary.run, { db } = App, table = Browse.table, column = Summary.column, busy = Summary.busy = { part: 0 };
    if (Summary.resultFor !== table + '\n' + column) Summary.result = null;
    Summary.problem = '';
    const stopped = () => run !== Summary.run;
    // A large view cannot be read in slices. When possible it is counted in the second thread, which can be stopped.
    const large = !db.describe(table).key.length && Browse.page.total > 100000;
    const ask = !large ? undefined : async (sql, params) => {
      const rest = [...params], text = SqlText.tokenize(sql).map(t => t.text === '?' ? SqlText.literal(rest.shift()) : t.text).join('');
      if (Runner.busy || !Runner.canRun({ sql: text, keyword: 'SELECT' }, db)) { await new Promise(r => setTimeout(r, 30)); return stopped() ? [] : db.query(sql, params, { log: false }).rows; }
      busy.worker = true;
      try { return (await Runner.run(text, db, Infinity)).rows; } finally { busy.worker = false; }
    };
    const timer = setTimeout(() => { if (!stopped()) { busy.shown = true; Summary.draw(); } }, 150);
    try {
      const result = await Summary.read(db, table, column, { ...options, ask, stopped, progress: part => { busy.part = part; if (busy.meter) busy.meter.value = part; } });
      if (stopped()) return;
      Summary.result = result; Summary.resultFor = table + '\n' + column;
    } catch (e) { if (stopped()) return; Summary.problem = e.message || String(e); Summary.result = null; }
    finally { clearTimeout(timer); }
    Summary.busy = null;
    Summary.draw();
  },

  /** Sets or removes the filter of this column in the grid. */
  pick(choice, key, pressed) {
    const { filters } = Browse.s, name = Summary.column, { mine } = Summary.scope(), before = mine ? Summary.picked.before : filters[name] || '';
    if (pressed) { filters[name] = mine ? before : ''; Summary.picked = null; }
    else if (!attempt(() => {
      const text = Summary.filterFor(App.db, Browse.table, name, choice);
      if (text === null) throw new Error(T('A filter cannot tell these rows from others that look the same.'));
      Summary.picked = { table: Browse.table, column: name, key, text, before };
      filters[name] = text;
    })) return;
    Summary.reload();
  },
  clear() { Browse.s.filters[Summary.column] = ''; Summary.picked = null; Summary.reload(); },
  reload() { clearTimeout(Browse.timer); Browse.offset = 0; Browse.grid.cell = null; Browse.load(true); },

  /** Fills the panel. The focus stays on the same control, because a click on a value draws everything again. */
  draw() {
    const { node } = Summary;
    if (!node) return;
    const focused = Summary.focused(), top = Dock.body.scrollTop;
    node.replaceChildren(...Summary.content());
    const restore = () => {
      if (focused && document.activeElement === document.body) [...node.querySelectorAll('[data-key]')].find(n => n.dataset.key === focused)?.focus({ preventScroll: true });
      Dock.body.scrollTop = top;
    };
    if (node.isConnected) restore(); else queueMicrotask(restore);        // the side panel puts a new node in place right after this
  },
  focused: () => document.activeElement?.closest?.('.summary') ? document.activeElement.dataset.key : null,

  content() {
    const { result: r, busy } = Summary, { info, total } = Browse.page, column = info.columns.find(c => c.name === Summary.column);
    const count = n => n.toLocaleString('en'), filter = Browse.s.filters[Summary.column], { active } = Summary.scope();
    const out = [el('div', { class: 'summary-head' },
      select(info.columns.map(c => c.name), Summary.column, v => { Summary.column = v; Dock.show('summary'); $('#summaryColumn').focus(); }, { id: 'summaryColumn', 'aria-label': T('Column to summarize'), 'data-key': 'column' }),
      button(T('Close'), () => Summary.close(), { class: 'plain', 'data-key': 'close' }))];
    if (busy?.shown) {
      const { key } = info;
      busy.meter = el('progress', { max: 1, 'aria-label': T('Rows read') });
      if (key.length) busy.meter.value = busy.part;
      out.push(el('div', { class: 'summary-busy' }, el('span', { role: 'status' }, T('Counting')), busy.meter, button(T('Stop'), () => { Summary.stop(); Summary.result = null; Summary.problem = T('Stopped.'); Summary.draw(); }, { 'data-key': 'stop' })));
    }
    if (Summary.problem) out.push(el('p', { role: 'status' }, Summary.problem), el('div', { class: 'row' }, button(T('Count again'), () => { Summary.resultKey = ''; Dock.show('summary'); }, { 'data-key': 'again' })));
    if (!r) return out;

    const whole = check(T('Whole table'), Summary.whole, { 'data-key': 'whole', onchange: e => { Summary.whole = e.target.checked; Dock.show('summary'); } });
    const plural = (n, word) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
    out.push(el('div', { class: 'summary-scope' }, el('p', {}, active && !Summary.whole ? T`Of the ${plural(r.rows, 'filtered row')}.` : T`Of all ${plural(r.rows, 'row')}.`), active && whole.node));
    if (filter) out.push(el('div', { class: 'summary-filter' }, el('span', { title: filter }, T`Filter ${filter.length > 60 ? filter.slice(0, 60) + '…' : filter}: ${plural(total, 'row')} in the grid`), button(T('Clear filter'), () => Summary.clear(), { 'data-key': 'clear' })));

    const text = v => typeof v === 'number' && !Number.isInteger(v) ? String(Number(v.toPrecision(10))) : Database.text(v), short = v => { const s = text(v); return s.length > 60 ? s.slice(0, 60) + '…' : s; };
    const value = v => el('span', { title: text(v) }, short(v)), average = v => String(Number(Math.abs(v) < 1 ? v.toPrecision(4) : v.toFixed(2)));
    const choose = (choice, key, label, props, ...inside) => {
      const pressed = !!filter && (Summary.scope().mine ? Summary.picked.key === key : choice.texts.includes(filter));
      return el('button', { type: 'button', 'data-key': key, 'aria-pressed': String(pressed), 'aria-label': label, onclick: () => Summary.pick(choice, key, pressed), ...props }, ...inside);
    };
    const rows = (n, v, key) => n ? choose(Summary.choice(column.name, { value: v }), key, T`${plural(n, 'row')}, use as filter`, { class: 'summary-count', title: T('Show these rows') }, count(n)) : '0';
    const facts = pairs => el('dl', {}, pairs.filter(Boolean).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
    const NAMES = { numbers: T('Numbers'), dates: T('Dates'), text: T('Text'), BLOBs: 'BLOBs' };
    if (r.parts.length) out.push(el('p', { class: r.parts.length > 1 ? 'notice' : 'summary-kind' }, r.parts.length > 1 ? T`Mixed: ${r.parts.map(p => `${count(p.n)} ${p.kind === 'text' ? (r.dates ? T('other text') : T('text')) : T(p.n === 1 ? p.kind.slice(0, -1) : p.kind)}`).join(', ')}.` : NAMES[r.parts[0].kind]));
    const onlyBlobs = r.blobs && !r.distinct;
    out.push(facts([[T`Empty (${Prefs.nullText || 'NULL'})`, rows(r.nulls, null, 'null')], !onlyBlobs && [T('Empty text'), rows(r.empty, '', 'empty')],
      !onlyBlobs && [r.blobs ? T('Different values, without BLOBs') : T('Different values'), (r.capped ? T('more than ') : '') + count(r.distinct)]]));

    const chart = (bars, kind, unit) => {
      if (bars.length < 2) return null;
      const high = Math.max(...bars.map(b => b.n)), range = b => b.from === b.to ? text(b.from) : `${short(b.from)} to ${short(b.to)}`;
      return el('div', { class: 'summary-chart' }, el('h3', {}, unit ? T`Rows per ${unit}` : T('Distribution')),
        el('div', { class: 'summary-bars', role: 'group', 'aria-label': unit ? T`Rows per ${unit}` : T('Distribution') }, bars.map((b, i) => choose(b.n ? Summary.choice(column.name, b, kind) : { texts: [] }, kind + i, `${range(b)}: ${plural(b.n, 'row')}`,
          { disabled: !b.n, title: `${range(b)}: ${plural(b.n, 'row')}` }, el('span', { style: `height:${b.n ? Math.max(3, 100 * b.n / high) : 0}%` })))),
        el('div', { class: 'summary-ends' }, value(bars[0].from), value(bars.at(-1).to)));
    };
    if (r.numbers) out.push(facts([[T('Minimum'), value(r.numbers.min)], [T('Maximum'), value(r.numbers.max)], [T('Average'), average(r.numbers.avg)], r.numbers.median !== null && [T('Median'), value(r.numbers.median)]]), chart(r.numbers.bars, 'numbers'));
    if (r.dates) out.push(facts([[T('Earliest'), value(r.dates.min)], [T('Latest'), value(r.dates.max)]]), chart(r.dates.bars, 'dates', r.dates.unit));
    if (r.text) out.push(facts([[T('Shortest'), plural(r.text.min, 'character')], [T('Longest'), plural(r.text.max, 'character')]]));
    if (r.blobs) out.push(facts([[T('Smallest BLOB'), plural(r.blobs.min, 'byte')], [T('Largest BLOB'), plural(r.blobs.max, 'byte')], [T('All BLOBs'), plural(r.blobs.bytes, 'byte')]]));
    if (r.capped) out.push(el('p', { class: 'hint' }, T('There are too many different values to keep them all. The list may miss a frequent one.')));

    if (r.top.length && r.top[0].n === 1 && r.distinct > 10) out.push(el('p', {}, T('No value occurs twice.')));
    else if (r.top.length) out.push(el('h3', {}, T('Most frequent values')), el('ol', { class: 'summary-top' }, r.top.map(({ value: v, n }) => el('li', {},
      choose(Summary.choice(column.name, { value: v }), 'value' + typeof v + text(v), `${v === '' ? T('Empty text') : short(v)}: ${plural(n, 'row')}`, { title: v === '' ? T('Empty text') : text(v) },
        el('i', { style: `width:${100 * n / r.top[0].n}%` }), el('span', { class: v === '' ? 'none' : '' }, v === '' ? T('empty text') : short(v)), el('b', {}, count(n)))))));
    return out.filter(Boolean);
  }
};
if (typeof module !== 'undefined') module.exports = Summary;
