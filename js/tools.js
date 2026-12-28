/* tools.js - the Tools tab: what DB Browser for SQLite does not offer. The work itself is done in analysis.js. */
const Tools = {
  title: T('Tools'),
  current: 'review', profileTable: null,
  LIST: [['review', T('Review changes')], ['quality', T('Data quality')], ['search', T('Search everywhere')], ['builder', T('Query builder')], ['compare', T('Compare databases')], ['samples', T('Sample rows')], ['docs', T('Documentation')], ['functions', T('SQL functions')], ['practice', T('SQL practice')]],

  build() {
    this.side = el('div', { class: 'tool-list', role: 'tablist', 'aria-label': T('Tools') }, this.LIST.map(([id, label]) => button(label, () => this.open(id), { class: 'plain', role: 'tab', id: 'tool-' + id })));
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
    const list = [...d.tables].sort((a, b) => (a.name === 'sqlite_sequence') - (b.name === 'sqlite_sequence')), cell = v => v === undefined ? '' : v === null ? Prefs.nullText : v instanceof Uint8Array ? T`BLOB, ${v.length} bytes` : Database.text(v).slice(0, 120);
    return [
      ...d.schema.map(s => el('details', { class: 'diff' }, el('summary', {}, el('span', { class: 'mark ' + s.change }, T(s.change)), ` ${T(s.type)} ${s.name}`), s.before && sqlBlock(s.before), s.after && sqlBlock(s.after))),
      ...list.map((t, n) => {
        if (t.skipped) return el('p', { class: 'hint' }, T`${t.name}: too many rows to compare.`);
        const rows = [...t.changed.map(r => ['changed', r]), ...t.added.map(r => ['added', r]), ...t.removed.map(r => ['removed', r])];
        return el('details', { class: 'diff', open: n < 3 }, el('summary', {}, el('strong', {}, t.name), ` ${[['changed', t.changed], ['added', t.added], ['removed', t.removed]].filter(x => x[1].length).map(([w, x]) => `${x.length} ${T(w)}`).join(', ')}`),
          el('div', { class: 'scroll' }, el('table', { class: 'plain-table diff-table' }, el('thead', {}, el('tr', {}, ['', ...t.columns].map(c => el('th', { scope: 'col' }, c)))),
            el('tbody', {}, rows.slice(0, 100).map(([kind, r]) => el('tr', { class: kind }, el('td', {}, el('span', { class: 'mark ' + kind }, T(kind))), t.columns.map((_, i) => kind === 'changed'
              ? r.cells.includes(i) ? el('td', {}, el('del', {}, cell(r.before[i])), ' ', el('ins', {}, cell(r.after[i]))) : el('td', { class: 'same' }, cell(r.after[i])) : el('td', {}, cell(r.row[i])))))))),
          rows.length > 100 ? el('p', { class: 'hint' }, T`${rows.length - 100} more rows.`) : null);
      })];
  },

  review() {
    const { db } = App;
    if (!db.pending) return el('p', {}, T('Nothing is pending. After you change something, this page shows every added, changed and removed row before you write it.'));
    const before = new Database(App.SQL, db.baseline);
    try {
      const d = Analysis.compare(before, db);
      return [el('p', {}, T`${db.steps.length} ${db.steps.length === 1 ? T('action') : T('actions')} since the last write. This is what Write Changes will make permanent.`),
        el('div', { class: 'row' }, button(T('Write Changes now'), () => App.write().then(() => this.open('review')), { class: 'primary' }), button(T('Undo last action'), () => App.undo()), button(T('Save as SQL script'), () => Files.saveSafely('changes.sql', Analysis.patch(d)))),
        ...this.differences(d, T('The pending actions cancel each other out: nothing would change.'))];
    } finally { before.close(); }
  },

  compare() {
    const out = el('div', { class: 'stack' });
    return [el('p', {}, T('Finds every difference between the open database and another file, and writes the SQL that turns one into the other.')),
      el('div', { class: 'row' }, button(T('Choose the other file'), async () => {
        const f = await Files.pick(Files.DB);
        if (!f) return;
        try {
          const other = await App.make(f);
          if (!other) return;
          const run = way => {
            const d = way ? Analysis.compare(App.db, other) : Analysis.compare(other, App.db);
            out.replaceChildren(el('p', {}, way ? T`What must change in ${App.db.name} to become ${f.name}:` : T`What must change in ${f.name} to become ${App.db.name}:`),
              el('div', { class: 'row' }, button(T('Other direction'), () => run(!way)), button(T('Copy as SQL'), () => copyText(Analysis.patch(d))), button(T('Save as SQL'), () => Files.saveSafely('patch.sql', Analysis.patch(d))),
                way && button(T('Apply here'), async () => { if (await confirmDialog(T('Apply the differences?'), T`${App.db.name} gets the content of ${f.name}. You can undo this until you write the changes.`, T('Apply'), false) && attempt(() => App.db.importSql(Analysis.patch(d)))) { App.changed(true); toast(T('Applied. Check it under Review changes.')); } })), ...this.differences(d, T('Both databases have the same content.')));
          };
          run(true);
        } catch (e) { toast(e.message, true); }
      }, { class: 'primary' })), out];
  },

  // ---------------------------------------------------------------- data quality

  quality() {
    const names = App.db.tableNames();
    if (!names.includes(this.profileTable)) this.profileTable = names.includes(Browse.table) ? Browse.table : names[0];
    if (!this.profileTable) return el('p', {}, T('There is no table yet.'));
    const p = Analysis.profile(App.db, this.profileTable), n = v => v === null ? '' : typeof v === 'number' ? v.toLocaleString('en', { maximumFractionDigits: 2 }) : String(v).slice(0, 40), all = [...p.warnings, ...p.columns.flatMap(c => c.warnings.map(w => `${c.name}: ${w}`))];
    return [el('div', { class: 'row' }, el('label', { class: 'inline' }, T('Table '), this.tableSelect('qualityTable', this.profileTable, v => { this.profileTable = v; this.open('quality'); }))),
      el('p', {}, T`${p.total.toLocaleString('en')} rows, ${p.columns.length} columns.`),
      all.length ? el('ul', { class: 'warnings' }, all.map(w => el('li', {}, w))) : el('p', { class: 'good' }, T('No problems found.')),
      el('div', { class: 'profile' }, p.columns.map(c => el('article', {},
        el('h3', {}, c.name, el('small', {}, ' ' + c.type)),
        el('div', { class: 'meter', title: T`${c.filled} of ${p.total} filled` }, el('span', { style: `width:${p.total ? 100 * c.filled / p.total : 0}%` })),
        el('dl', {}, [[T('Filled'), `${p.total ? Math.round(100 * c.filled / p.total) : 0}%`], [T('Different'), c.distinct.toLocaleString('en')], c.min instanceof Uint8Array ? null : [T('Lowest'), n(c.min)], c.max instanceof Uint8Array ? null : [T('Highest'), n(c.max)], c.avg === null || c.pk ? null : [T('Average'), n(c.avg)]].filter(Boolean).flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
        c.histogram ? el('div', { class: 'histogram', role: 'img', 'aria-label': T`Distribution from ${n(c.min)} to ${n(c.max)}` }, c.histogram.map(h => el('span', { style: `height:${100 * h / Math.max(...c.histogram)}%`, title: String(h) })))
          : c.top.length ? el('ol', { class: 'top' }, c.top.map(([v, k]) => el('li', {}, el('span', {}, Database.text(v).slice(0, 40) || T('(blank)')), el('b', {}, k.toLocaleString('en'))))) : null)))];
  },

  // ---------------------------------------------------------------- search

  search() {
    const out = el('div', { class: 'stack' }), input = el('input', { type: 'text', id: 'searchText', value: this.searched || '', placeholder: T('A name, a number, a part of a word') });
    const go = () => attempt(() => {
      this.searched = input.value.trim();
      if (!this.searched) return;
      const found = Analysis.search(App.db, this.searched);
      out.replaceChildren(el('p', {}, found.length ? T`Found in ${found.length} columns.` : T('Not found in any table.')), found.length ? plainTable([T('Table'), T('Column'), T('Rows'), T('Examples'), ''], found.map(f => [Database.label(f.table), f.column, String(f.count), f.samples.map(v => Database.text(v).slice(0, 60)).join(' · '),
        button(T('Show rows'), () => App.openTable(f.table, { [f.column]: `/${this.searched.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[iıİI]/g, '[iıİI]')}/` }, f))])) : '');
    });
    if (this.searched) go();
    return [el('p', {}, T('Looks in every column of every table. Capital letters and accents do not matter: yasar finds Yaşar.')), el('form', { class: 'row', onsubmit: e => { e.preventDefault(); go(); } }, input, el('button', { type: 'submit', class: 'primary' }, T('Search'))), out];
  },

  // ---------------------------------------------------------------- query builder

  builder() {
    const model = Analysis.model(App.db);
    if (!model.length) return el('p', {}, T('There is no table yet.'));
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
      if (!b.columns.length) throw new Error(T('Tick at least one column.'));
      const field = c => c.total === 'countd' ? `count(DISTINCT ${sqlOf(c.key)})` : c.total ? `${c.total}(${sqlOf(c.key)})` : sqlOf(c.key), groups = b.columns.some(c => c.total) ? b.columns.filter(c => !c.total) : [];
      const where = b.where.filter(w => w.text.trim()).map(w => { const a = all.find(x => x.key === w.key), f = Database.filter(a.column, w.text.trim()), p = [...f.params]; return f.sql.replace(/\?/g, () => SqlText.literal(p.shift())).replace(id(a.name), a.sql); });
      return [`SELECT ${b.columns.map(c => `${field(c)} AS ${id(title(c))}`).join(',\n       ')}`, `FROM ${id(b.base)}`, ...b.joined.map(j => `JOIN ${id(j.table)} ON ${id(j.child)}.${id(j.from)} = ${id(j.parent)}.${id(j.to)}`),
        where.length && `WHERE ${where.join('\n  AND ')}`, groups.length && `GROUP BY ${groups.map(c => sqlOf(c.key)).join(', ')}`, b.order && b.columns.some(c => title(c) === b.order) && `ORDER BY ${id(b.order)}${b.desc ? ' DESC' : ''}`, `LIMIT ${Math.max(1, Math.floor(b.limit) || 100)};`].filter(Boolean).join('\n');
    };
    const update = () => { try { out.replaceChildren(sqlBlock(sql())); } catch (e) { out.replaceChildren(el('p', { class: 'hint' }, e.message)); } };
    const again = () => this.open('builder');
    const tableBox = t => el('fieldset', {}, el('legend', {}, t, t !== b.base ? button(T('Remove'), () => { const i = b.joined.findIndex(j => j.table === t); b.joined.splice(i); again(); }, { class: 'plain' }) : null),
      all.filter(a => a.table === t).map(a => {
        const c = b.columns.find(x => x.key === a.key), box = check(a.name, !!c, { onchange: e => { if (e.target.checked) b.columns.push({ key: a.key, total: '' }); else b.columns = b.columns.filter(x => x.key !== a.key); again(); } });
        return el('div', { class: 'pair' }, box.node, c ? select(TOTALS, c.total, v => { c.total = v; again(); }, { 'aria-label': T`Show ${a.name} as` }) : null);
      }));
    update();
    return [el('p', {}, T('Builds a SELECT without typing SQL. Related tables are joined through their foreign keys.')),
      el('div', { class: 'row' }, el('label', { class: 'inline' }, T('Start with '), select(model.map(t => t.name), b.base, v => { this.query = { ...b, base: v, joined: [], columns: [], where: [], order: '' }; again(); }, { id: 'builderBase' })), possible.map(l => button(T`Add ${l.table}`, () => { b.joined.push(l); again(); }))),
      el('div', { class: 'builder' }, inside.map(tableBox)),
      el('h3', {}, T('Conditions')), ...b.where.map((w, i) => el('div', { class: 'row' }, select(all.map(a => a.key), w.key, v => { w.key = v; update(); }, { 'aria-label': T('Column') }), el('input', { type: 'text', value: w.text, placeholder: T('=x, >5, 10~20, =NULL, text'), 'aria-label': T('Condition'), oninput: e => { w.text = e.target.value; update(); } }), button(T('Remove'), () => { b.where.splice(i, 1); again(); }, { class: 'plain' }))),
      el('div', { class: 'row' }, button(T('Add condition'), () => { b.where.push({ key: all[0].key, text: '' }); again(); }), el('label', { class: 'inline' }, T('Sort by '), select([['', T('nothing')], ...b.columns.map(title)], b.order, v => { b.order = v; update(); }, { id: 'builderSort' })), check(T('Highest first'), b.desc, { onchange: e => { b.desc = e.target.checked; update(); } }).node,
        el('label', { class: 'inline' }, T('At most '), el('input', { type: 'number', min: 1, value: b.limit, oninput: e => { b.limit = Number(e.target.value); update(); } }))),
      out, el('div', { class: 'row' }, button(T('Run in Execute SQL'), () => attempt(() => { const text = sql(); App.show(Execute); Execute.add(T('Query'), text + '\n'); Execute.run(false); }), { class: 'primary' }), button(T('Copy SQL'), () => attempt(() => { copyText(sql()); })))];
  },

  // ---------------------------------------------------------------- sample rows, documentation, functions

  samples() {
    const table = this.tableSelect('sampleTable', Browse.table, null, { views: false, all: false }), count = el('input', { type: 'number', id: 'sampleCount', min: 1, max: 100000, value: 50 });
    if (!table.value) table.selectedIndex = 0;
    return [el('p', {}, T('Fills a table with invented rows, to test a design or to practise. Names and types of the columns decide what is written, and foreign keys point to rows that exist.')),
      el('div', { class: 'row' }, el('label', { class: 'inline' }, T('Table '), table), el('label', { class: 'inline' }, T('Rows '), count), button(T('Add rows'), () => {
        if (!count.checkValidity() || !table.value) { toast(T('Choose a table and a number up to 100,000.'), true); return; }
        if (attempt(() => Analysis.addSampleRows(App.db, table.value, Number(count.value), Date.now() % 1e9))) { toast(T`${count.value} rows added to ${table.value}.`); App.openTable(table.value); App.changed(true); }
      }, { class: 'primary', disabled: App.db.readOnly }))];
  },

  docs() {
    const text = Analysis.documentation(App.db);
    return [el('p', {}, T('Describes every table, column and link of this database, ready for a report or a repository.')),
      el('div', { class: 'row' }, button(T('Save as Markdown'), () => Files.saveSafely(App.db.name.replace(/\.\w+$/, '') + '.md', text), { class: 'primary' }), button(T('Copy'), () => copyText(text)), button(T('Print'), () => printNode(App.db.name, el('pre', {}, text)))), el('pre', { class: 'sql' }, text)];
  },

  functions() {
    const list = Prefs.functions, name = el('input', { type: 'text', id: 'fnName', placeholder: T('name') }), code = el('textarea', { id: 'fnCode', class: 'mono', rows: 4, spellcheck: false, placeholder: '(a, b) => a + b' });
    const save = () => attempt(() => {
      const f = { name: name.value.trim(), code: code.value.trim() };
      if (!/^[A-Za-z_]\w*$/.test(f.name)) throw new Error(T('Use letters, digits and _ in the name.'));
      Prefs.addFunction(App.db, f);
      Prefs.functions = [...list.filter(x => x.name !== f.name), f]; Prefs.save(); toast(T`${f.name}() can now be used in SQL.`); this.open('functions');
    });
    return [el('p', {}, T('Adds your own functions to SQL, written in JavaScript. This replaces the loadable extensions of the desktop program, which a browser cannot run. Two functions are always there: regexp, used by REGEXP, and fold, which removes accents and capitals.')),
      el('div', { class: 'row' }, button(T('Example: initials'), () => { name.value = 'initials'; code.value = "text => text.split(' ').map(w => w[0]).join('')"; }), button(T('Example: days between'), () => { name.value = 'days_between'; code.value = '(a, b) => (new Date(b) - new Date(a)) / 864e5'; })),
      field(T('Name'), name), field('JavaScript', code), el('div', { class: 'row' }, button(T('Save function'), save, { class: 'primary' })),
      list.length ? plainTable([T('Name'), T('Code'), ''], list.map(f => [f.name, f.code, button(T('Edit'), () => { name.value = f.name; code.value = f.code; name.focus(); })])) : null];
  },

  // ---------------------------------------------------------------- SQL practice

  /** Answers and progress. They stay in this browser, like the preferences. */
  get learned() {
    if (PracticeDesk.active) return PracticeDesk.learned(PracticeDesk.active);
    if (this.progress) return this.progress;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem('litebench-practice')); } catch { /* storage is blocked or empty */ }
    return this.progress = { solved: [], answers: {}, current: '', ...saved };
  },
  keepLearned() { if (PracticeDesk.active) { PracticeDesk.keep(PracticeDesk.active); return; } try { localStorage.setItem('litebench-practice', JSON.stringify(this.learned)); } catch { /* works for this visit only */ } },

  practice() {
    if (PracticeDesk.page) return PracticeDesk[PracticeDesk.page]();
    const set = PracticeDesk.active, all = set ? PracticeDesk.exercises(set) : Practice.EXERCISES, p = this.learned, at = Math.max(0, all.findIndex(e => e.id === p.current)), exercise = all[at];
    const go = n => { Runner.busy && this.checking && Runner.stop(); p.current = all[n].id; this.keepLearned(); this.open('practice'); $('#answer').focus(); };
    const out = el('div', { class: 'stack' }), message = el('p', { class: 'answer-message', role: 'status' });
    const input = el('textarea', { id: 'answer', class: 'mono', rows: 6, spellcheck: false, autocapitalize: 'off', 'aria-label': T('Your answer'), value: p.answers[exercise.id] || '',
      oninput: () => { p.answers[exercise.id] = input.value; this.keepLearned(); },
      onkeydown: e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); checkIt(); } } });
    const rows = (r, columns) => [el('div', { class: 'scroll' }, plainTable(columns, r.slice(0, 20))), r.length > 20 ? el('p', { class: 'hint' }, T`${r.length - 20} more rows.`) : null];
    const stop = button(T('Stop'), () => Runner.stop(), { class: 'danger', hidden: true });
    const say = (text, kind) => { message.className = 'answer-message ' + kind; message.textContent = text; };
    const checkIt = async () => {
      if (this.checking) return;
      this.checking = true; out.replaceChildren(); say('', '');
      const slow = setTimeout(() => { stop.hidden = false; say(T('Running …'), ''); }, 200);
      let databases;
      try {
        databases = set ? PracticeDesk.databases(set) : this.databases ||= Practice.databases(App.SQL);
        const r = await Practice.check(databases, exercise, input.value, async (s, db) => {
          if (Runner.canRun(s, db)) { try { return await Runner.run(s.sql, db, 50000); } catch (e) { if (!e.noWorker) throw e; } }
          return db.execute(s);
        });
        if (set) PracticeDesk.note(set, exercise, input.value, r.ok);
        say(r.message, r.ok ? 'good' : 'dialog-error');
        out.replaceChildren(...[r.result && el('h3', {}, T`Your result, ${r.result.rows.length} ${r.result.rows.length === 1 ? T('row') : T('rows')}`), ...(r.result ? rows(r.result.rows, r.result.columns) : []),
          !r.ok && r.expected && el('details', {}, el('summary', {}, T('Show the expected result')), ...rows(r.expected, exercise.columns).filter(Boolean))].filter(Boolean));
        if (r.ok && !p.solved.includes(exercise.id)) { p.solved.push(exercise.id); this.keepLearned(); mark(); }
      } catch (e) { if (set && !e.stopped) PracticeDesk.note(set, exercise, input.value, false); say(e.stopped ? T('The query was stopped.') : [`${e.message}.`, Analysis.explain(databases[0], e.message)].filter(Boolean).join(' '), 'dialog-error'); }
      finally { clearTimeout(slow); stop.hidden = true; this.checking = false; }
    };
    const list = el('div', { class: 'exercises' }), count = el('p', { role: 'status' });
    const mark = () => {
      count.textContent = p.solved.length === all.length ? T`All ${all.length} exercises solved.` : T`${p.solved.length} of ${all.length} exercises solved.`;
      list.replaceChildren(...[...new Set(all.map(e => e.level))].map(level => el('div', {}, el('h3', {}, level), el('div', { class: 'row' }, all.map((e, n) => e.level === level ? button(`${n + 1}${p.solved.includes(e.id) ? ' ✓' : ''}`, () => go(n),
        { class: n === at ? 'selected' : p.solved.includes(e.id) ? 'solved' : '', title: e.title, 'aria-label': T`Exercise ${n + 1}, ${e.title}${p.solved.includes(e.id) ? T(', solved') : ''}`, 'aria-current': n === at ? 'true' : undefined }) : null)))));
    };
    mark();
    const reveal = (label, node, seen) => { const b = button(label, () => { node.hidden = !node.hidden; seen?.(); b.setAttribute('aria-expanded', String(!node.hidden)); }, { 'aria-expanded': 'false' }); node.hidden = true; return b; };
    const hint = el('p', { class: 'notice' }, exercise.hint), solution = el('div', { class: 'stack' }, sqlBlock(SqlText.format(exercise.solution)), el('p', { class: 'hint' }, T('One way to do it. Other queries with the same result are right too.')));
    return [PracticeDesk.bar(), el('p', {}, T`${set ? T`${set.title}: questions` : T('Questions')} about ${set ? set.name : T('the sample library')}, checked automatically. They use their own copy of the data, so the database you have open is never changed.${set && !set.databases[1] ? T(' This set has one database, so answers are not tried on other rows.') : ''}`), count, list,
      el('h3', { class: 'exercise-title' }, `${at + 1}. ${exercise.title}`), el('p', {}, exercise.task), exercise.columns && el('p', {}, T('Columns to show: '), el('strong', {}, exercise.columns.join(', '))),
      set ? PracticeDesk.data(set) : el('details', {}, el('summary', {}, T('Tables and columns')), el('ul', { class: 'schema-list' }, ['authors', 'books', 'members', 'loans'].map(t => el('li', {}, el('strong', {}, t), ': ' + Practice.TABLES[t])))),
      input, el('div', { class: 'row' }, button(T('Check answer'), checkIt, { class: 'primary', title: 'Ctrl+Enter' }), stop, exercise.hint && reveal(T('Hint'), hint), (!set || set.solutions) && reveal(T('Solution'), solution, () => set && PracticeDesk.sawSolution(set, exercise)),
        button(T('Previous'), () => go(at - 1), { disabled: at === 0 }), button(T('Next'), () => go(at + 1), { disabled: at === all.length - 1 }),
        button(T('Start over'), async () => { if (await confirmDialog(T('Start over?'), T('Your answers and your progress are deleted.'), T('Delete'))) { if (set) PracticeDesk.forget(set); else this.progress = { solved: [], answers: {}, current: '' }; this.keepLearned(); this.open('practice'); } }, { disabled: !p.solved.length && !Object.keys(p.answers).length })),
      exercise.hint && hint, (!set || set.solutions) && solution, message, out, set && PracticeDesk.handIn(set)];
  }
};
