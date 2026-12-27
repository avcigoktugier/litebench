/* tools.js - the Tools tab: what DB Browser for SQLite does not offer. The work itself is done in analysis.js. */
const Tools = {
  title: 'Tools',
  current: 'review', profileTable: null,
  LIST: [['review', 'Review changes'], ['quality', 'Data quality'], ['search', 'Search everywhere'], ['builder', 'Query builder'], ['compare', 'Compare databases'], ['samples', 'Sample rows'], ['docs', 'Documentation'], ['functions', 'SQL functions']],

  build() {
    this.side = el('div', { class: 'tool-list', role: 'tablist', 'aria-label': 'Tools' }, this.LIST.map(([id, label]) => button(label, () => this.open(id), { class: 'plain', role: 'tab', id: 'tool-' + id })));
    this.panel = el('div', { class: 'tool' });
    this.node = el('div', { class: 'tools-view' }, this.side, this.panel);
  },
  show() { this.open(this.current); },
  open(id) {
    this.current = id;
    for (const b of this.side.children) b.setAttribute('aria-selected', String(b.id === 'tool-' + id));
    try { this.panel.replaceChildren(el('h2', {}, this.LIST.find(l => l[0] === id)[1]), ...[this[id]()].flat().filter(Boolean)); }
    catch (e) { this.panel.replaceChildren(el('p', { class: 'dialog-error' }, `${e.message}. ${Analysis.explain(App.db, e.message)}`)); }
  },
  tableSelect(id, value, onchange, options) { return select(App.db.tableNames(options).filter(n => n !== 'sqlite_sequence').map(n => [n, Database.label(n)]), value, onchange, { id }); },

  // ---------------------------------------------------------------- differences

  /** Shows the result of Analysis.compare. */
  differences(d, empty) {
    if (!d.schema.length && !d.tables.length) return [el('p', { class: 'good' }, empty)];
    const list = [...d.tables].sort((a, b) => (a.name === 'sqlite_sequence') - (b.name === 'sqlite_sequence')), cell = v => v === undefined ? '' : v === null ? Prefs.nullText : v instanceof Uint8Array ? `BLOB, ${v.length} bytes` : Database.text(v).slice(0, 120);
    return [
      ...d.schema.map(s => el('details', { class: 'diff' }, el('summary', {}, el('span', { class: 'mark ' + s.change }, s.change), ` ${s.type} ${s.name}`), s.before && sqlBlock(s.before), s.after && sqlBlock(s.after))),
      ...list.map((t, n) => {
        if (t.skipped) return el('p', { class: 'hint' }, `${t.name}: too many rows to compare.`);
        const rows = [...t.changed.map(r => ['changed', r]), ...t.added.map(r => ['added', r]), ...t.removed.map(r => ['removed', r])];
        return el('details', { class: 'diff', open: n < 3 }, el('summary', {}, el('strong', {}, t.name), ` ${[['changed', t.changed], ['added', t.added], ['removed', t.removed]].filter(x => x[1].length).map(([w, x]) => `${x.length} ${w}`).join(', ')}`),
          el('div', { class: 'scroll' }, el('table', { class: 'plain-table diff-table' }, el('thead', {}, el('tr', {}, ['', ...t.columns].map(c => el('th', { scope: 'col' }, c)))),
            el('tbody', {}, rows.slice(0, 100).map(([kind, r]) => el('tr', { class: kind }, el('td', {}, el('span', { class: 'mark ' + kind }, kind)), t.columns.map((_, i) => kind === 'changed'
              ? r.cells.includes(i) ? el('td', {}, el('del', {}, cell(r.before[i])), ' ', el('ins', {}, cell(r.after[i]))) : el('td', { class: 'same' }, cell(r.after[i])) : el('td', {}, cell(r.row[i])))))))),
          rows.length > 100 ? el('p', { class: 'hint' }, `${rows.length - 100} more rows.`) : null);
      })];
  },

  review() {
    const { db } = App;
    if (!db.pending) return el('p', {}, 'Nothing is pending. After you change something, this page shows every added, changed and removed row before you write it.');
    const before = new Database(App.SQL, db.baseline);
    try {
      const d = Analysis.compare(before, db);
      return [el('p', {}, `${db.steps.length} ${db.steps.length === 1 ? 'action' : 'actions'} since the last write. This is what Write Changes will make permanent.`),
        el('div', { class: 'row' }, button('Write Changes now', () => App.write().then(() => this.open('review')), { class: 'primary' }), button('Undo last action', () => App.undo()), button('Save as SQL script', () => Files.saveSafely('changes.sql', Analysis.patch(d)))),
        ...this.differences(d, 'The pending actions cancel each other out: nothing would change.')];
    } finally { before.close(); }
  },

  compare() {
    const out = el('div', { class: 'stack' });
    return [el('p', {}, 'Finds every difference between the open database and another file, and writes the SQL that turns one into the other.'),
      el('div', { class: 'row' }, button('Choose the other file', async () => {
        const f = await Files.pick(Files.DB);
        if (!f) return;
        try {
          const other = await App.make(f);
          if (!other) return;
          const run = way => {
            const d = way ? Analysis.compare(App.db, other) : Analysis.compare(other, App.db);
            out.replaceChildren(el('p', {}, way ? `What must change in ${App.db.name} to become ${f.name}:` : `What must change in ${f.name} to become ${App.db.name}:`),
              el('div', { class: 'row' }, button('Other direction', () => run(!way)), button('Copy as SQL', () => copyText(Analysis.patch(d))), button('Save as SQL', () => Files.saveSafely('patch.sql', Analysis.patch(d))),
                way && button('Apply here', async () => { if (await confirmDialog('Apply the differences?', `${App.db.name} gets the content of ${f.name}. You can undo this until you write the changes.`, 'Apply', false) && attempt(() => App.db.importSql(Analysis.patch(d)))) { App.changed(true); toast('Applied. Check it under Review changes.'); } })), ...this.differences(d, 'Both databases have the same content.'));
          };
          run(true);
        } catch (e) { toast(e.message, true); }
      }, { class: 'primary' })), out];
  },

  // ---------------------------------------------------------------- data quality

  quality() {
    const names = App.db.tableNames();
    if (!names.includes(this.profileTable)) this.profileTable = names.includes(Browse.table) ? Browse.table : names[0];
    if (!this.profileTable) return el('p', {}, 'There is no table yet.');
    const p = Analysis.profile(App.db, this.profileTable), n = v => v === null ? '' : typeof v === 'number' ? v.toLocaleString('en', { maximumFractionDigits: 2 }) : String(v).slice(0, 40), all = [...p.warnings, ...p.columns.flatMap(c => c.warnings.map(w => `${c.name}: ${w}`))];
    return [el('div', { class: 'row' }, el('label', { class: 'inline' }, 'Table ', this.tableSelect('qualityTable', this.profileTable, v => { this.profileTable = v; this.open('quality'); }))),
      el('p', {}, `${p.total.toLocaleString('en')} rows, ${p.columns.length} columns.`),
      all.length ? el('ul', { class: 'warnings' }, all.map(w => el('li', {}, w))) : el('p', { class: 'good' }, 'No problems found.'),
      el('div', { class: 'profile' }, p.columns.map(c => el('article', {},
        el('h3', {}, c.name, el('small', {}, ' ' + c.type)),
        el('div', { class: 'meter', title: `${c.filled} of ${p.total} filled` }, el('span', { style: `width:${p.total ? 100 * c.filled / p.total : 0}%` })),
        el('dl', {}, [['Filled', `${p.total ? Math.round(100 * c.filled / p.total) : 0}%`], ['Different', c.distinct.toLocaleString('en')], c.min instanceof Uint8Array ? null : ['Lowest', n(c.min)], c.max instanceof Uint8Array ? null : ['Highest', n(c.max)], c.avg === null || c.pk ? null : ['Average', n(c.avg)]].filter(Boolean).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
        c.histogram ? el('div', { class: 'histogram', role: 'img', 'aria-label': `Distribution from ${n(c.min)} to ${n(c.max)}` }, c.histogram.map(h => el('span', { style: `height:${100 * h / Math.max(...c.histogram)}%`, title: String(h) })))
          : c.top.length ? el('ol', { class: 'top' }, c.top.map(([v, k]) => el('li', {}, el('span', {}, Database.text(v).slice(0, 40) || '(blank)'), el('b', {}, k.toLocaleString('en'))))) : null)))];
  },

  // ---------------------------------------------------------------- search

  search() {
    const out = el('div', { class: 'stack' }), input = el('input', { type: 'text', id: 'searchText', value: this.searched || '', placeholder: 'A name, a number, a part of a word' });
    const go = () => attempt(() => {
      this.searched = input.value.trim();
      if (!this.searched) return;
      const found = Analysis.search(App.db, this.searched);
      out.replaceChildren(el('p', {}, found.length ? `Found in ${found.length} columns.` : 'Not found in any table.'), found.length ? plainTable(['Table', 'Column', 'Rows', 'Examples', ''], found.map(f => [Database.label(f.table), f.column, String(f.count), f.samples.map(v => Database.text(v).slice(0, 60)).join(' · '),
        button('Show rows', () => App.openTable(f.table, { [f.column]: `/${this.searched.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[iıİI]/g, '[iıİI]')}/` }, f))])) : '');
    });
    if (this.searched) go();
    return [el('p', {}, 'Looks in every column of every table. Capital letters and accents do not matter: yasar finds Yaşar.'), el('form', { class: 'row', onsubmit: e => { e.preventDefault(); go(); } }, input, el('button', { type: 'submit', class: 'primary' }, 'Search')), out];
  },

  // ---------------------------------------------------------------- query builder

  builder() {
    const model = Analysis.model(App.db);
    if (!model.length) return el('p', {}, 'There is no table yet.');
    const b = this.query && model.some(t => t.name === this.query.base) ? this.query : (this.query = { base: (model.find(t => t.links.length > 1) || model[0]).name, joined: [], columns: [], where: [], order: '', desc: false, limit: 100 });
    // Every link between a table that is in the query and one that is not can be added.
    const inside = [b.base, ...b.joined.map(j => j.table)];
    const links = model.flatMap(t => t.links.map(l => ({ child: t.name, from: l.from, parent: l.table, to: l.to })));
    const possible = links.flatMap(l => [inside.includes(l.child) && !inside.includes(l.parent) ? { table: l.parent, ...l } : null, inside.includes(l.parent) && !inside.includes(l.child) ? { table: l.child, ...l } : null]).filter(Boolean).filter((l, i, all) => all.findIndex(x => x.table === l.table) === i);
    const id = SqlText.ident, all = inside.flatMap(t => model.find(m => m.name === t).columns.map(c => ({ key: `${t}.${c.name}`, sql: `${id(t)}.${id(c.name)}`, table: t, name: c.name, column: c })));
    b.columns = b.columns.filter(c => all.some(a => a.key === c.key)); b.where = b.where.filter(w => all.some(a => a.key === w.key));
    const sqlOf = key => all.find(a => a.key === key).sql, out = el('div', { class: 'stack' });
    const TOTALS = [['', 'value'], ['count', 'count'], ['countd', 'count different'], ['sum', 'sum'], ['avg', 'average'], ['min', 'lowest'], ['max', 'highest']];
    const names = b.columns.map(c => c.key.split('.').at(-1)), title = c => { const n = c.key.slice(c.key.indexOf('.') + 1); return c.total ? `${c.total === 'countd' ? 'count' : c.total}_${n}` : names.filter(x => x === n).length > 1 ? c.key.replace('.', '_') : n; };
    const sql = () => {
      if (!b.columns.length) throw new Error('Tick at least one column.');
      const field = c => c.total === 'countd' ? `count(DISTINCT ${sqlOf(c.key)})` : c.total ? `${c.total}(${sqlOf(c.key)})` : sqlOf(c.key), groups = b.columns.some(c => c.total) ? b.columns.filter(c => !c.total) : [];
      const where = b.where.filter(w => w.text.trim()).map(w => { const a = all.find(x => x.key === w.key), f = Database.filter(a.column, w.text.trim()), p = [...f.params]; return f.sql.replace(/\?/g, () => SqlText.literal(p.shift())).replace(id(a.name), a.sql); });
      return [`SELECT ${b.columns.map(c => `${field(c)} AS ${id(title(c))}`).join(',\n       ')}`, `FROM ${id(b.base)}`, ...b.joined.map(j => `JOIN ${id(j.table)} ON ${id(j.child)}.${id(j.from)} = ${id(j.parent)}.${id(j.to)}`),
        where.length && `WHERE ${where.join('\n  AND ')}`, groups.length && `GROUP BY ${groups.map(c => sqlOf(c.key)).join(', ')}`, b.order && b.columns.some(c => title(c) === b.order) && `ORDER BY ${id(b.order)}${b.desc ? ' DESC' : ''}`, `LIMIT ${Math.max(1, Math.floor(b.limit) || 100)};`].filter(Boolean).join('\n');
    };
    const update = () => { try { out.replaceChildren(sqlBlock(sql())); } catch (e) { out.replaceChildren(el('p', { class: 'hint' }, e.message)); } };
    const again = () => this.open('builder');
    const tableBox = t => el('fieldset', {}, el('legend', {}, t, t !== b.base ? button('Remove', () => { const i = b.joined.findIndex(j => j.table === t); b.joined.splice(i); again(); }, { class: 'plain' }) : null),
      all.filter(a => a.table === t).map(a => {
        const c = b.columns.find(x => x.key === a.key), box = check(a.name, !!c, { onchange: e => { if (e.target.checked) b.columns.push({ key: a.key, total: '' }); else b.columns = b.columns.filter(x => x.key !== a.key); again(); } });
        return el('div', { class: 'pair' }, box.node, c ? select(TOTALS, c.total, v => { c.total = v; again(); }, { 'aria-label': `Show ${a.name} as` }) : null);
      }));
    update();
    return [el('p', {}, 'Builds a SELECT without typing SQL. Related tables are joined through their foreign keys.'),
      el('div', { class: 'row' }, el('label', { class: 'inline' }, 'Start with ', select(model.map(t => t.name), b.base, v => { this.query = { ...b, base: v, joined: [], columns: [], where: [], order: '' }; again(); }, { id: 'builderBase' })), possible.map(l => button(`Add ${l.table}`, () => { b.joined.push(l); again(); }))),
      el('div', { class: 'builder' }, inside.map(tableBox)),
      el('h3', {}, 'Conditions'), ...b.where.map((w, i) => el('div', { class: 'row' }, select(all.map(a => a.key), w.key, v => { w.key = v; update(); }, { 'aria-label': 'Column' }), el('input', { type: 'text', value: w.text, placeholder: '=x, >5, 10~20, =NULL, text', 'aria-label': 'Condition', oninput: e => { w.text = e.target.value; update(); } }), button('Remove', () => { b.where.splice(i, 1); again(); }, { class: 'plain' }))),
      el('div', { class: 'row' }, button('Add condition', () => { b.where.push({ key: all[0].key, text: '' }); again(); }), el('label', { class: 'inline' }, 'Sort by ', select([['', 'nothing'], ...b.columns.map(title)], b.order, v => { b.order = v; update(); }, { id: 'builderSort' })), check('Highest first', b.desc, { onchange: e => { b.desc = e.target.checked; update(); } }).node,
        el('label', { class: 'inline' }, 'At most ', el('input', { type: 'number', min: 1, value: b.limit, oninput: e => { b.limit = Number(e.target.value); update(); } }))),
      out, el('div', { class: 'row' }, button('Run in Execute SQL', () => attempt(() => { const text = sql(); App.show(Execute); Execute.add('Query', text + '\n'); Execute.run(false); }), { class: 'primary' }), button('Copy SQL', () => attempt(() => { copyText(sql()); })))];
  },

  // ---------------------------------------------------------------- sample rows, documentation, functions

  samples() {
    const table = this.tableSelect('sampleTable', Browse.table, null, { views: false, all: false }), count = el('input', { type: 'number', id: 'sampleCount', min: 1, max: 100000, value: 50 });
    if (!table.value) table.selectedIndex = 0;
    return [el('p', {}, 'Fills a table with invented rows, to test a design or to practise. Names and types of the columns decide what is written, and foreign keys point to rows that exist.'),
      el('div', { class: 'row' }, el('label', { class: 'inline' }, 'Table ', table), el('label', { class: 'inline' }, 'Rows ', count), button('Add rows', () => {
        if (!count.checkValidity() || !table.value) { toast('Choose a table and a number up to 100,000.', true); return; }
        if (attempt(() => Analysis.addSampleRows(App.db, table.value, Number(count.value), Date.now() % 1e9))) { toast(`${count.value} rows added to ${table.value}.`); App.openTable(table.value); App.changed(true); }
      }, { class: 'primary', disabled: App.db.readOnly }))];
  },

  docs() {
    const text = Analysis.documentation(App.db);
    return [el('p', {}, 'Describes every table, column and link of this database, ready for a report or a repository.'),
      el('div', { class: 'row' }, button('Save as Markdown', () => Files.saveSafely(App.db.name.replace(/\.\w+$/, '') + '.md', text), { class: 'primary' }), button('Copy', () => copyText(text)), button('Print', () => printNode(App.db.name, el('pre', {}, text)))), el('pre', { class: 'sql' }, text)];
  },

  functions() {
    const list = Prefs.functions, name = el('input', { type: 'text', id: 'fnName', placeholder: 'name' }), code = el('textarea', { id: 'fnCode', class: 'mono', rows: 4, spellcheck: false, placeholder: '(a, b) => a + b' });
    const save = () => attempt(() => {
      const f = { name: name.value.trim(), code: code.value.trim() };
      if (!/^[A-Za-z_]\w*$/.test(f.name)) throw new Error('Use letters, digits and _ in the name.');
      Prefs.addFunction(App.db, f);
      Prefs.functions = [...list.filter(x => x.name !== f.name), f]; Prefs.save(); toast(`${f.name}() can now be used in SQL.`); this.open('functions');
    });
    return [el('p', {}, 'Adds your own functions to SQL, written in JavaScript. This replaces the loadable extensions of the desktop program, which a browser cannot run. Two functions are always there: regexp, used by REGEXP, and fold, which removes accents and capitals.'),
      el('div', { class: 'row' }, button('Example: initials', () => { name.value = 'initials'; code.value = "text => text.split(' ').map(w => w[0]).join('')"; }), button('Example: days between', () => { name.value = 'days_between'; code.value = '(a, b) => (new Date(b) - new Date(a)) / 864e5'; })),
      field('Name', name), field('JavaScript', code), el('div', { class: 'row' }, button('Save function', save, { class: 'primary' })),
      list.length ? plainTable(['Name', 'Code', ''], list.map(f => [f.name, f.code, button('Edit', () => { name.value = f.name; code.value = f.code; name.focus(); })])) : null];
  }
};
