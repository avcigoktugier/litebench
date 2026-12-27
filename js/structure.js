/* structure.js - the Database Structure tab: the object tree, and the dialogs that change the schema. */
const Structure = {
  title: 'Database Structure',
  selected: null, open: new Set(),

  build() {
    this.tools = el('div', { class: 'tools', role: 'toolbar', 'aria-label': 'Structure' });
    this.tree = el('div', { class: 'tree' });
    this.detail = el('div', { class: 'detail' });
    this.node = el('div', { class: 'structure' }, this.tools, el('div', { class: 'split' }, this.tree, this.detail));
  },

  show() {
    const objects = App.db.objects().filter(o => o.kind !== 'shadow');
    this.selected = objects.find(o => o.name === this.selected?.name && o.type === this.selected?.type) || objects.find(o => o.type === 'table') || null;
    const table = this.selected?.type === 'table' && this.selected.kind === 'table' && this.selected.name !== 'sqlite_sequence';
    const row = ['table', 'view'].includes(this.selected?.type);
    this.tools.replaceChildren(
      button('Create Table', () => this.createTable()),
      button('Create Index', () => this.createIndex(), { disabled: !objects.some(o => o.kind === 'table') }),
      button('Modify Table', () => this.modifyTable(this.selected.name), { disabled: !table }),
      button('Browse Table', () => App.openTable(this.selected.name), { disabled: !row }),
      button('Delete', () => this.remove(this.selected), { disabled: !this.selected || this.selected.name === 'sqlite_sequence' }));

    this.tree.replaceChildren(...[['table', 'Tables'], ['index', 'Indices'], ['view', 'Views'], ['trigger', 'Triggers']].map(([type, label]) => {
      const list = objects.filter(o => o.type === type);
      return el('section', {}, el('h2', {}, `${label} (${list.length})`), el('ul', {}, list.map(o => this.item(o))));
    }));
    this.showDetail();
  },

  item(o) {
    const id = o.type + ':' + o.name, hasColumns = ['table', 'view'].includes(o.type), open = this.open.has(id);
    const isSelected = this.selected?.name === o.name && this.selected.type === o.type;
    const toggle = () => { open ? this.open.delete(id) : this.open.add(id); this.show(); };
    let columns = null;
    if (open) {
      try {
        columns = el('ul', { class: 'columns' }, App.db.describe(o.name).columns.map(c =>
          el('li', {}, el('span', { class: c.pk ? 'pk' : '' }, c.name), el('code', {}, c.type || 'no type'))));
      } catch (e) { columns = el('p', { class: 'dialog-error' }, e.message); }     // a view can refer to a deleted table
    }
    return el('li', {}, el('div', { class: isSelected ? 'item selected' : 'item' },
      hasColumns ? button(open ? '▾' : '▸', toggle, { class: 'plain twist', 'aria-expanded': String(open), 'aria-label': `Columns of ${o.name}` }) : el('span', { class: 'twist' }),
      button(o.name, () => { this.selected = o; this.show(); }, { class: 'plain name', 'aria-pressed': String(isSelected), ondblclick: hasColumns ? () => App.openTable(o.name) : null }),
      ['index', 'trigger'].includes(o.type) ? el('small', {}, 'on ' + o.table) : null), columns);
  },

  showDetail() {
    const o = this.selected;
    if (!o) {
      this.detail.replaceChildren(el('p', { class: 'empty' }, 'This database is empty. Create a table, or import a CSV or SQL file.'));
      return;
    }
    const parts = [el('h2', {}, o.name)];
    if (['table', 'view'].includes(o.type)) {
      try {
        const info = App.db.describe(o.name);
        const count = Number(App.db.value(`SELECT count(*) FROM ${SqlText.ident(o.name)}`));
        const keys = App.db.query('SELECT "from", "table", "to" FROM pragma_foreign_key_list(?)', [o.name], { log: false }).rows;
        parts.push(el('p', {}, `${count.toLocaleString('en')} rows, ${info.columns.length} columns`));
        parts.push(el('table', { class: 'plain-table' },
          el('thead', {}, el('tr', {}, ['Column', 'Type', 'Not null', 'Default', 'References'].map(h => el('th', { scope: 'col' }, h)))),
          el('tbody', {}, info.columns.map(c => {
            const fk = keys.find(k => k[0] === c.name);
            return el('tr', {}, el('td', { class: c.pk ? 'pk' : '' }, c.name), el('td', {}, c.type), el('td', {}, c.notnull ? 'yes' : ''),
              el('td', {}, c.dflt ?? ''), el('td', {}, fk ? `${fk[1]}${fk[2] ? '.' + fk[2] : ''}` : ''));
          }))));
      } catch (e) { parts.push(el('p', { class: 'dialog-error' }, e.message)); }
    }
    if (o.sql) parts.push(el('h3', {}, 'Definition'), sqlBlock(o.sql));
    this.detail.replaceChildren(...parts);
  },

  async remove(o) {
    const extra = o.type === 'table' ? ' All of its rows are deleted too.' : '';
    if (!await confirmDialog(`Delete ${o.type} ${o.name}?`, `You can still undo this with Revert Changes until you write the changes.${extra}`, 'Delete')) return;
    if (attempt(() => App.db.drop(o))) App.changed(true);
  },

  // ---------------------------------------------------------------- dialogs

  async createTable() {
    const targets = App.db.objects().filter(o => o.kind === 'table' && o.name !== 'sqlite_sequence').flatMap(t =>
      App.db.describe(t.name).columns.filter(c => c.pk).map(c => [JSON.stringify({ table: t.name, column: c.name }), `${t.name}.${c.name}`]));
    const name = el('input', { type: 'text', id: 'tableName', oninput: () => update(), autocomplete: 'off' });
    const body = el('tbody'), preview = el('div');
    const fields = [];
    const cell = (label, child) => el('td', { 'data-label': label }, child);
    const add = (init = {}) => {
      const f = {
        name: el('input', { type: 'text', value: init.name || '', 'aria-label': 'Column name', oninput: () => update() }),
        type: select(['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB'], init.type || 'TEXT', () => update(), { 'aria-label': 'Type' }),
        ...Object.fromEntries([['notnull', 'Not null'], ['pk', 'Primary key'], ['ai', 'Auto-increment'], ['unique', 'Unique']].map(([k, label]) =>
          [k, el('input', { type: 'checkbox', checked: !!init[k], 'aria-label': label, onchange: () => { if (k === 'ai' && f.ai.checked) { f.pk.checked = true; f.type.value = 'INTEGER'; } update(); } })])),
        dflt: el('input', { type: 'text', 'aria-label': 'Default', oninput: () => update() }),
        check: el('input', { type: 'text', 'aria-label': 'Check', oninput: () => update() }),
        fk: select([['', 'none'], ...targets], '', () => update(), { 'aria-label': 'Foreign key' })
      };
      const row = el('tr', {}, cell('Name', f.name), cell('Type', f.type), cell('NN', f.notnull), cell('PK', f.pk), cell('AI', f.ai), cell('U', f.unique),
        cell('Default', f.dflt), cell('Check', f.check), cell('Foreign key', f.fk),
        cell('', button('Remove', () => { fields.splice(fields.indexOf(f), 1); row.remove(); update(); }, { class: 'plain' })));
      fields.push(f); body.append(row);
      return f;
    };
    const sql = () => {
      if (!name.value.trim()) throw new Error('Give the table a name.');
      if (!fields.length) throw new Error('A table needs at least one column.');
      if (fields.some(f => !f.name.value.trim())) throw new Error('Every column needs a name.');
      return Database.createTableSql(name.value.trim(), fields.map(f => ({
        name: f.name.value.trim(), type: f.type.value, notnull: f.notnull.checked, pk: f.pk.checked, ai: f.ai.checked, unique: f.unique.checked,
        dflt: f.dflt.value.trim(), check: f.check.value.trim(), fk: f.fk.value ? JSON.parse(f.fk.value) : null
      })));
    };
    const update = () => { try { preview.replaceChildren(sqlBlock(sql())); } catch (e) { preview.replaceChildren(el('p', { class: 'hint' }, e.message)); } };
    add({ name: 'id', type: 'INTEGER', pk: true, ai: true });
    update();
    const done = await dialog('Create table', [
      field('Table name', name),
      el('div', { class: 'scroll' }, el('table', { class: 'plain-table editor-table' },
        el('thead', {}, el('tr', {}, [['Name'], ['Type'], ['NN', 'Not null'], ['PK', 'Primary key'], ['AI', 'Auto-increment'], ['U', 'Unique'], ['Default'], ['Check'], ['Foreign key'], ['']]
          .map(([t, title]) => el('th', { scope: 'col', title }, t)))), body)),
      el('div', { class: 'row' }, button('Add column', () => { add().name.focus(); update(); })), preview
    ], { ok: 'Create', wide: true, onOk: () => App.db.runSchema(sql()) });
    if (done) { this.selected = { type: 'table', name: name.value.trim() }; App.changed(true); }
  },

  async createIndex() {
    const tables = App.db.objects().filter(o => o.kind === 'table' && o.name !== 'sqlite_sequence').map(o => o.name);
    const name = el('input', { type: 'text', id: 'indexName', autocomplete: 'off', oninput: () => update() });
    const table = select(tables, tables.includes(this.selected?.name) ? this.selected.name : tables[0], () => list(), { id: 'indexTable' });
    const unique = check('Unique', false, { onchange: () => update() });
    const where = el('input', { type: 'text', id: 'indexWhere', placeholder: 'for example: returned_on IS NULL', oninput: () => update() });
    const box = el('div', { class: 'column-list' }), preview = el('div');
    let picked = [];                                   // in the order the user ticked them
    const list = () => {
      picked = [];
      box.replaceChildren(...App.db.describe(table.value).columns.map(c => {
        const item = { name: c.name, desc: false };
        const use = check(c.name, false, { onchange: e => { if (e.target.checked) picked.push(item); else picked.splice(picked.indexOf(item), 1); update(); } });
        return el('div', {}, use.node, select([['', 'Ascending'], ['1', 'Descending']], '', v => { item.desc = !!v; update(); }, { 'aria-label': `Order of ${c.name}` }));
      }));
      update();
    };
    const sql = () => {
      if (!name.value.trim()) throw new Error('Give the index a name.');
      if (!picked.length) throw new Error('Tick at least one column.');
      return Database.createIndexSql({ name: name.value.trim(), table: table.value, columns: picked, unique: unique.input.checked, where: where.value.trim() });
    };
    const update = () => { try { preview.replaceChildren(sqlBlock(sql())); } catch (e) { preview.replaceChildren(el('p', { class: 'hint' }, e.message)); } };
    list();
    const done = await dialog('Create index', [
      el('div', { class: 'fields' }, field('Index name', name), field('Table', table)), unique.node, box,
      field('Only rows where (optional)', where), preview
    ], { ok: 'Create', onOk: () => App.db.runSchema(sql()) });
    if (done) { this.selected = { type: 'index', name: name.value.trim() }; App.changed(true); }
  },

  /** Uses only what ALTER TABLE offers, so constraints that this dialog does not show are never lost. */
  async modifyTable(table) {
    const id = SqlText.ident;
    const name = el('input', { type: 'text', id: 'renameTable', value: table, oninput: () => update() });
    const body = el('tbody'), preview = el('div'), items = [];
    const add = original => {
      const item = {
        original,
        name: el('input', { type: 'text', value: original?.name || '', 'aria-label': 'Column name', oninput: () => update() }),
        type: original ? el('span', {}, original.type) : select(['TEXT', 'INTEGER', 'REAL', 'NUMERIC', 'BLOB'], 'TEXT', () => update(), { 'aria-label': 'Type' }),
        notnull: original ? el('span', {}, original.notnull ? 'yes' : '') : el('input', { type: 'checkbox', 'aria-label': 'Not null', onchange: () => update() }),
        dflt: original ? el('span', {}, original.dflt ?? '') : el('input', { type: 'text', 'aria-label': 'Default', oninput: () => update() }),
        dropped: false
      };
      const row = el('tr', {}, [item.name, item.type, item.notnull, item.dflt].map(n => el('td', {}, n)), el('td', {},
        button('Remove', e => {
          if (!original) { items.splice(items.indexOf(item), 1); row.remove(); }
          else { item.dropped = !item.dropped; item.name.disabled = item.dropped; row.classList.toggle('dropped', item.dropped); e.target.textContent = item.dropped ? 'Keep' : 'Remove'; }
          update();
        }, { class: 'plain' })));
      items.push(item); body.append(row);
      return item;
    };
    const statements = () => {
      const alter = `ALTER TABLE ${id(table)} `, old = items.filter(i => i.original);
      if (!name.value.trim() || items.some(i => !i.dropped && !i.name.value.trim())) throw new Error('Names cannot be empty.');
      return [
        ...old.filter(i => i.dropped).map(i => `${alter}DROP COLUMN ${id(i.original.name)}`),
        ...old.filter(i => !i.dropped && i.name.value.trim() !== i.original.name).map(i => `${alter}RENAME COLUMN ${id(i.original.name)} TO ${id(i.name.value.trim())}`),
        ...items.filter(i => !i.original).map(i => `${alter}ADD COLUMN ${id(i.name.value.trim())} ${i.type.value}${i.notnull.checked ? ' NOT NULL' : ''}${i.dflt.value.trim() ? ' DEFAULT ' + Database.defaultSql(i.dflt.value) : ''}`),
        ...(name.value.trim() !== table ? [`${alter}RENAME TO ${id(name.value.trim())}`] : [])
      ];
    };
    const update = () => { try { const s = statements(); preview.replaceChildren(s.length ? sqlBlock(s.join(';\n') + ';') : el('p', { class: 'hint' }, 'Nothing has been changed yet.')); } catch (e) { preview.replaceChildren(el('p', { class: 'hint' }, e.message)); } };
    App.db.describe(table).columns.forEach(add);
    update();
    const done = await dialog(`Modify table ${table}`, [
      field('Table name', name),
      el('div', { class: 'scroll' }, el('table', { class: 'plain-table editor-table' },
        el('thead', {}, el('tr', {}, ['Name', 'Type', 'Not null', 'Default', ''].map(t => el('th', { scope: 'col' }, t)))), body)),
      el('div', { class: 'row' }, button('Add column', () => { add().name.focus(); update(); })), preview
    ], { ok: 'Apply', wide: true, onOk: () => { const s = statements(); if (s.length) App.db.runSchema(...s); } });
    if (done && App.db.pending) { this.selected = { type: 'table', name: name.value.trim() }; App.changed(true); }
  }
};
