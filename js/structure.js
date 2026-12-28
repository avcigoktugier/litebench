/* structure.js - the Database Structure tab: the object tree, and the dialogs that change the schema. */
const Structure = {
  title: T('Database Structure'),
  selected: null, open: new Set(), counts: false, search: '',

  build() {
    this.tools = el('div', { class: 'tools', role: 'toolbar', 'aria-label': T('Structure') });
    this.tree = el('div', { class: 'tree' });
    this.detail = el('div', { class: 'detail' });
    this.node = el('div', { class: 'structure' }, this.tools, el('div', { class: 'split' }, this.tree, this.detail));
  },

  /** toolbarOnly: for the command palette, which reads the buttons while another tab is open. */
  show(toolbarOnly = false) {
    const objects = ['main', ...App.db.attached.map(a => a.schema)].flatMap(s => App.db.objects(s)).filter(o => o.kind !== 'shadow');
    this.selected = objects.find(o => o.name === this.selected?.name && o.type === this.selected?.type) || objects.find(o => o.type === 'table') || null;
    const sel = this.selected, own = sel?.schema === 'main' && !App.db.readOnly, table = own && sel.type === 'table' && sel.kind === 'table' && sel.name !== 'sqlite_sequence';
    this.tools.replaceChildren(
      button(T('Create Table'), () => this.tableDialog(), { disabled: App.db.readOnly, class: 'lead' }),
      button(T('Create Index'), () => this.indexDialog(), { disabled: App.db.readOnly || !objects.some(o => o.kind === 'table') }),
      menu(T('Create Other'), [[T('View'), () => this.definitionDialog('view', null, 'CREATE VIEW view_name AS\nSELECT * FROM table_name')], [T('Trigger'), () => this.definitionDialog('trigger', null, 'CREATE TRIGGER trigger_name AFTER INSERT ON table_name\nBEGIN\n\tUPDATE table_name SET column_name = 1 WHERE rowid = NEW.rowid;\nEND')]]),
      button(T('Modify'), () => table ? this.tableDialog(sel.name) : sel.type === 'index' ? this.indexDialog(sel) : this.definitionDialog(sel.type, sel, sel.sql), { disabled: !(table || (own && sel.type !== 'table' && sel.sql)) }),
      button(T('Browse Table'), () => App.openTable(sel.name), { disabled: !['table', 'view'].includes(sel?.type) }),
      button(T('Delete'), () => this.remove(sel), { disabled: !own || sel.name === 'sqlite_sequence' }),
      menu(T('View'), [[T('Refresh'), () => this.show()], [this.counts ? T('Hide row counts') : T('Show row counts'), () => { this.counts = !this.counts; this.show(); }], [T('Open all'), () => { objects.forEach(o => this.open.add(o.type + ':' + o.name)); this.show(); }], [T('Close all'), () => { this.open.clear(); this.show(); }],
        [T('Copy CREATE statement'), () => sel?.sql && copyText(sel.sql + ';')], [T('Print structure'), () => this.print(objects)]]));

    if (toolbarOnly) return;
    const wanted = Database.fold(this.search), hit = o => !wanted || Database.fold(o.name).includes(wanted) || (['table', 'view'].includes(o.type) && this.columns(o.name).some(c => Database.fold(c.name).includes(wanted)));
    const box = this.tree.querySelector('#treeSearch') || el('input', { type: 'text', id: 'treeSearch', placeholder: T('Find a table or column'), 'aria-label': T('Find a table or column'), oninput: e => { this.search = e.target.value; this.show(); e.target.focus(); } });
    this.tree.replaceChildren(box, ...['main', ...App.db.attached.map(a => a.schema)].flatMap(schema => [
      schema === 'main' ? null : el('h2', { class: 'schema-name' }, `${schema} (${App.db.attached.find(a => a.schema === schema).name})`),
      ...[['table', T('Tables')], ['index', T('Indices')], ['view', T('Views')], ['trigger', T('Triggers')]].map(([type, label]) => {
        const list = objects.filter(o => o.type === type && o.schema === schema && hit(o));
        return schema !== 'main' && !list.length ? null : el('section', {}, el('h2', {}, `${label} (${list.length})`), el('ul', {}, list.map(o => this.item(o))));
      })]).filter(Boolean));
    this.showDetail();
  },

  columns(name) { try { return App.db.describe(name).columns; } catch { return []; } },
  count(name) { try { return Number(App.db.value(`SELECT count(*) FROM ${Database.table(name)}`)).toLocaleString('en'); } catch { return '?'; } },

  item(o) {
    const id = o.type + ':' + o.name, hasColumns = ['table', 'view'].includes(o.type), open = this.open.has(id);
    const isSelected = this.selected?.name === o.name && this.selected.type === o.type, name = Database.split(o.name)[1];
    const toggle = () => { open ? this.open.delete(id) : this.open.add(id); this.show(); };
    const columns = open && hasColumns ? el('ul', { class: 'columns' }, this.columns(o.name).map(c => el('li', {}, el('span', { class: c.pk ? 'pk' : '' }, c.name), el('code', {}, c.type || T('no type'))))) : null;
    return el('li', {}, el('div', { class: isSelected ? 'item selected' : 'item' },
      hasColumns ? button(open ? '▾' : '▸', toggle, { class: 'plain twist', 'aria-expanded': String(open), 'aria-label': T`Columns of ${name}` }) : el('span', { class: 'twist' }),
      button(name, () => { this.selected = o; this.show(); }, { class: 'plain name', 'aria-pressed': String(isSelected), ondblclick: hasColumns ? () => App.openTable(o.name) : null }),
      ['index', 'trigger'].includes(o.type) ? el('small', {}, T('on ') + o.table) : this.counts ? el('small', {}, T`${this.count(o.name)} rows`) : null), columns);
  },

  showDetail() {
    const o = this.selected;
    if (!o) { this.detail.replaceChildren(el('p', { class: 'empty' }, T('This database is empty. Create a table, or import a CSV, Excel or SQL file.'))); return; }
    const parts = [el('h2', {}, Database.label(o.name))];
    if (['table', 'view'].includes(o.type)) {
      try {
        const info = App.db.describe(o.name), [schema, t] = Database.split(o.name);
        const keys = App.db.query('SELECT "from", "table", "to" FROM pragma_foreign_key_list(?, ?)', [t, schema], { log: false }).rows;
        parts.push(el('p', {}, T`${this.count(o.name)} rows, ${info.columns.length} columns`));
        parts.push(el('table', { class: 'plain-table' },
          el('thead', {}, el('tr', {}, [T('Column'), T('Type'), T('Not null'), T('Default'), T('References')].map(h => el('th', { scope: 'col' }, h)))),
          el('tbody', {}, info.columns.map(c => {
            const fk = keys.find(k => k[0] === c.name);
            return el('tr', {}, el('td', { class: c.pk ? 'pk' : '' }, c.name), el('td', {}, c.type), el('td', {}, c.notnull ? T('yes') : ''),
              el('td', {}, c.dflt ?? ''), el('td', {}, fk ? `${fk[1]}${fk[2] ? '.' + fk[2] : ''}` : ''));
          }))));
      } catch (e) { parts.push(el('p', { class: 'dialog-error' }, `${e.message}. ${Analysis.explain(App.db, e.message)}`)); }
    }
    if (o.sql) parts.push(el('h3', {}, T('Definition')), sqlBlock(o.sql));
    this.detail.replaceChildren(...parts);
  },

  print(objects) { printNode(T`Structure of ${App.db.name}`, ...objects.filter(o => o.sql).flatMap(o => [el('h2', {}, `${o.type} ${Database.label(o.name)}`), el('pre', {}, o.sql)])); },

  async remove(o) {
    const extra = o.type === 'table' ? T(' All of its rows are deleted too.') : '';
    if (!await confirmDialog(T`Delete ${T(o.type)} ${o.name}?`, T`Undo brings it back until you write the changes.${extra}`, T('Delete'))) return;
    if (attempt(() => App.db.drop(o))) App.changed(true);
  },

  // ---------------------------------------------------------------- dialogs

  /** Create a table, or change one: the same dialog. */
  async tableDialog(table = null) {
    let old = { name: '', fields: [], constraints: [], withoutRowid: false, strict: false };
    if (table !== null && !attempt(() => { old = Ddl.parse(App.db.objects().find(o => o.type === 'table' && o.name === table).sql); })) return;
    const targets = App.db.objects().filter(o => o.kind === 'table' && o.name !== 'sqlite_sequence').flatMap(t => App.db.describe(t.name).columns.map(c => ({ table: t.name, column: c.name, pk: c.pk }))).sort((a, b) => !!b.pk - !!a.pk);
    const label = fk => `${fk.table}${fk.column ? '.' + fk.column : ''}`;
    const name = el('input', { type: 'text', id: 'tableName', value: old.name, oninput: () => update(), autocomplete: 'off' });
    const body = el('tbody'), preview = el('div'), rows = [];
    const cell = (title, child) => el('td', { 'data-label': title }, child);
    const add = (init = {}) => {
      const text = (key, title, extra = {}) => el('input', { type: 'text', value: init[key] || '', 'aria-label': title, oninput: () => update(), ...extra });
      const links = [['', T('none')], ...(init.fk ? [['old', label(init.fk) + (init.fk.rest ? ' …' : '')]] : []), ...targets.map(t => [JSON.stringify({ table: t.table, column: t.column }), label(t)])];
      const f = {
        name: text('name', T('Column name')), type: text('type', T('Type'), { list: 'types' }),
        ...Object.fromEntries([['notnull', T('Not null')], ['pk', T('Primary key')], ['ai', T('Auto-increment')], ['unique', T('Unique')]].map(([k, title]) =>
          [k, el('input', { type: 'checkbox', checked: !!init[k], 'aria-label': title, onchange: () => { if (k === 'ai' && f.ai.checked) { f.pk.checked = true; f.type.value = 'INTEGER'; } update(); } })])),
        dflt: text('dflt', T('Default')), check: text('check', T('Check')),
        collate: select([['', ''], 'NOCASE', 'RTRIM', 'BINARY', ...(init.collate && !['NOCASE', 'RTRIM', 'BINARY'].includes(init.collate.toUpperCase()) ? [init.collate] : [])], init.collate?.toUpperCase() || '', () => update(), { 'aria-label': T('Collation') }),
        fk: select(links, init.fk ? 'old' : '', () => { f.rest.hidden = !f.fk.value; update(); }, { 'aria-label': T('Foreign key') }),
        rest: text('', T('On delete, on update'), { value: init.fk?.rest || '', placeholder: 'ON DELETE CASCADE', hidden: !init.fk, list: 'actions' })
      };
      const move = d => () => { const at = rows.indexOf(entry), to = Math.abs(d) > 1 ? (d < 0 ? 0 : rows.length - 1) : at + d; if (to < 0 || to >= rows.length) return; rows.splice(at, 1); rows.splice(to, 0, entry); body.replaceChildren(...rows.map(r => r.row)); update(); };
      const row = el('tr', {}, cell('', el('div', { class: 'arrows' }, button('↑', move(-1), { class: 'plain', 'aria-label': T('Move up') }), button('↓', move(1), { class: 'plain', 'aria-label': T('Move down') }), button('⤒', move(-2), { class: 'plain', 'aria-label': T('Move to the top'), title: T('Move to the top') }), button('⤓', move(2), { class: 'plain', 'aria-label': T('Move to the bottom'), title: T('Move to the bottom') }))), cell(T('Name'), f.name), cell(T('Type'), f.type), cell('NN', f.notnull), cell('PK', f.pk), cell('AI', f.ai), cell('U', f.unique),
        cell(T('Default'), f.dflt), cell(T('Check'), f.check), cell(T('Collation'), f.collate), cell(T('Foreign key'), el('div', {}, f.fk, f.rest)),
        cell('', button(T('Remove'), () => { rows.splice(rows.indexOf(entry), 1); row.remove(); update(); }, { class: 'plain' })));
      const entry = { row, name: f.name, get: () => ({ original: init.original, extra: init.extra || '', name: f.name.value.trim(), type: f.type.value.trim(), notnull: f.notnull.checked, pk: f.pk.checked, ai: f.ai.checked, unique: f.unique.checked, dflt: f.dflt.value.trim(), check: f.check.value.trim(), collate: f.collate.value,
        fk: f.fk.value ? { ...(f.fk.value === 'old' ? init.fk : JSON.parse(f.fk.value)), rest: f.rest.value.trim() } : null }) };
      rows.push(entry); body.append(row);
      return f;
    };
    const constraints = el('textarea', { id: 'constraints', class: 'mono', rows: 2, value: old.constraints.join('\n'), oninput: () => update(), placeholder: T('One per line, for example: UNIQUE (first_name, last_name)') });
    const withoutRowid = check(T('Without rowid'), old.withoutRowid, { onchange: () => update() }), strict = check(T('Strict types'), old.strict, { onchange: () => update() });
    const definition = () => {
      if (!name.value.trim()) throw new Error(T('Give the table a name.'));
      if (!rows.length) throw new Error(T('A table needs at least one column.'));
      const fields = rows.map(r => r.get());
      if (fields.some(f => !f.name)) throw new Error(T('Every column needs a name.'));
      return { name: name.value.trim(), fields, constraints: constraints.value.split('\n').filter(l => l.trim()), withoutRowid: withoutRowid.input.checked, strict: strict.input.checked };
    };
    const sql = () => { const d = definition(); return Ddl.build(d.name, d.fields, d); };
    const update = () => { try { preview.replaceChildren(sqlBlock(sql())); } catch (e) { preview.replaceChildren(el('p', { class: 'hint' }, e.message)); } };
    if (table === null) add({ name: 'id', type: 'INTEGER', pk: true, ai: true }); else old.fields.forEach(f => add({ ...f, original: f.name }));
    update();
    const kept = old.fields.filter(f => f.extra).map(f => `${f.name}: ${f.extra}`);
    const done = await dialog(table === null ? T('Create table') : T`Modify table ${table}`, [
      field(T('Table name'), name),
      el('datalist', { id: 'types' }, ['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB', 'DATE', 'BOOLEAN'].map(v => el('option', { value: v }))),
      el('datalist', { id: 'actions' }, ['ON DELETE CASCADE', 'ON DELETE SET NULL', 'ON DELETE RESTRICT', 'ON DELETE CASCADE ON UPDATE CASCADE'].map(v => el('option', { value: v }))),
      el('div', { class: 'scroll' }, el('table', { class: 'plain-table editor-table' },
        el('thead', {}, el('tr', {}, [[''], [T('Name')], [T('Type')], ['NN', T('Not null')], ['PK', T('Primary key')], ['AI', T('Auto-increment')], ['U', T('Unique')], [T('Default')], [T('Check')], [T('Collation')], [T('Foreign key')], ['']]
          .map(([t, title]) => el('th', { scope: 'col', title }, t)))), body)),
      el('div', { class: 'row wide-gap' }, button(T('Add column'), () => { add({ type: Prefs.fieldType }).name.focus(); update(); }), withoutRowid.node, strict.node),
      kept.length ? el('p', { class: 'hint' }, T`Also kept: ${kept.join('; ')}`) : null,
      field(T('More constraints'), constraints), preview
    ].filter(Boolean), { ok: table === null ? T('Create') : T('Apply'), wide: true, onOk: () => table === null ? App.db.runSchema(sql()) : App.db.alterTable(table, definition()) });
    if (done) { this.selected = { type: 'table', name: name.value.trim() }; if (table !== null && Browse.table === table) Browse.open(name.value.trim()); App.changed(true); }
  },

  async indexDialog(old = null) {
    // An index that this dialog cannot show completely is edited as text.
    const parts = old?.sql.match(/^CREATE\s+(UNIQUE\s+)?INDEX\s+[\s\S]*?\sON\s+[^(]+\(([\s\S]*?)\)\s*(?:WHERE\s+([\s\S]+))?$/i);
    if (old && (!parts || /[()]/.test(parts[2]) || /COLLATE/i.test(parts[2]))) { this.definitionDialog('index', old, old.sql); return; }
    const tables = App.db.objects().filter(o => o.kind === 'table' && o.name !== 'sqlite_sequence').map(o => o.name);
    const name = el('input', { type: 'text', id: 'indexName', autocomplete: 'off', value: old?.name || '', oninput: () => update() });
    const table = select(tables, old?.table || (tables.includes(this.selected?.name) ? this.selected.name : tables[0]), () => list(), { id: 'indexTable' });
    const unique = check(T('Unique'), !!parts?.[1], { onchange: () => update() });
    const where = el('input', { type: 'text', id: 'indexWhere', value: parts?.[3] || '', placeholder: T('for example: returned_on IS NULL'), oninput: () => update() });
    const expression = el('input', { type: 'text', id: 'indexExpression', placeholder: T('for example: lower(name)'), oninput: () => update() });
    const box = el('div', { class: 'column-list' }), preview = el('div');
    let picked = [];                                   // in the order the user ticked them
    const list = first => {
      picked = [];
      const before = first && parts ? parts[2].split(',').map(x => ({ name: Ddl.unquote(x.trim().replace(/\s+(ASC|DESC)$/i, '')), desc: /\sDESC$/i.test(x.trim()) })) : [];
      const items = App.db.describe(table.value).columns.map(c => ({ name: c.name, desc: !!before.find(b => b.name.toLowerCase() === c.name.toLowerCase())?.desc }));
      picked = before.map(b => items.find(i => i.name.toLowerCase() === b.name.toLowerCase())).filter(Boolean);
      box.replaceChildren(...items.map(item => {
        const use = check(item.name, picked.includes(item), { onchange: e => { if (e.target.checked) picked.push(item); else picked.splice(picked.indexOf(item), 1); update(); } });
        return el('div', {}, use.node, select([['', T('Ascending')], ['1', T('Descending')]], item.desc ? '1' : '', v => { item.desc = !!v; update(); }, { 'aria-label': T`Order of ${item.name}` }));
      }));
      update();
    };
    const sql = () => {
      const columns = [...picked, ...(expression.value.trim() ? [{ expression: expression.value.trim() }] : [])];
      if (!name.value.trim()) throw new Error(T('Give the index a name.'));
      if (!columns.length) throw new Error(T('Tick at least one column.'));
      return Database.createIndexSql({ name: name.value.trim(), table: table.value, columns, unique: unique.input.checked, where: where.value.trim() });
    };
    const update = () => { try { preview.replaceChildren(sqlBlock(sql())); } catch (e) { preview.replaceChildren(el('p', { class: 'hint' }, e.message)); } };
    list(true);
    const done = await dialog(old ? T`Modify index ${old.name}` : T('Create index'), [
      el('div', { class: 'fields' }, field(T('Index name'), name), field(T('Table'), table)), unique.node, box,
      field(T('Expression (optional)'), expression), field(T('Only rows where (optional)'), where), preview
    ], { ok: old ? T('Apply') : T('Create'), onOk: () => old ? App.db.redefine(old, sql()) : App.db.runSchema(sql()) });
    if (done) { this.selected = { type: 'index', name: name.value.trim() }; App.changed(true); }
  },

  /** Views, triggers and unusual indexes are written as SQL. */
  async definitionDialog(type, old, sql) {
    const text = el('textarea', { id: 'definition', class: 'mono', rows: 12, spellcheck: false, value: sql });
    const done = await dialog(old ? T`Modify ${T(type)} ${old.name}` : T`Create ${T(type)}`, text, { ok: old ? T('Apply') : T('Create'), wide: true, onOk: () => {
      const list = SqlText.splitStatements(text.value);
      if (list.length !== 1 || !new RegExp(`^CREATE\\s+(UNIQUE\\s+|TEMP\\w*\\s+)?${type}\\b`, 'i').test(list[0].sql)) throw new Error(T`Write one CREATE ${type.toUpperCase()} statement.`);
      if (old) App.db.redefine(old, list[0].sql); else App.db.runSchema(list[0].sql);
      if (type === 'view') App.db.objects().filter(o => o.type === 'view' && o.sql === list[0].sql).forEach(o => App.db.query(`SELECT * FROM ${SqlText.ident(o.name)} LIMIT 0`, [], { log: false }));
    } });
    if (done) App.changed(true);
  }
};
