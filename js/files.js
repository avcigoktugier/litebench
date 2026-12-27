/* files.js - opening files, saving files, and the import dialogs. */
const Files = {
  handle: null,           // set when the browser lets us write back to the opened file (Chrome, Edge)

  /** Lets the user choose a file. Resolves to {name, bytes} or null. */
  pick(accept) {
    return new Promise(resolve => {
      const input = $('#picker');
      input.value = ''; input.accept = accept;
      input.onchange = async () => resolve(input.files[0] ? Files.read(input.files[0]) : null);
      input.oncancel = () => resolve(null);
      input.click();
    });
  },
  read: async file => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }),

  /** Offers a file as a download. */
  async save(name, data) {
    const url = URL.createObjectURL(new Blob([data]));
    el('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  },

  async pickDatabase() {
    if (!window.showOpenFilePicker) {
      const f = await Files.pick('.db,.sqlite,.sqlite3,.db3,.s3db');
      return f && { ...f, handle: null };
    }
    try {
      const [handle] = await showOpenFilePicker();
      return { ...await Files.read(await handle.getFile()), handle };
    } catch (e) {
      if (e.name === 'AbortError') return null;
      const f = await Files.pick('.db,.sqlite,.sqlite3,.db3,.s3db');   // the picker is blocked, for example in a frame
      return f && { ...f, handle: null };
    }
  },

  /** Writes the database to the file it came from, or else as a download. Returns what happened, for the message. */
  async saveDatabase(db) {
    const bytes = db.toBytes();
    if (Files.handle) {
      const out = await Files.handle.createWritable();     // the browser asks for permission here
      await out.write(bytes);
      await out.close();
      return `Saved to ${db.name}.`;
    }
    await Files.save(db.name, bytes);
    return `${db.name} was saved as a download.`;
  },

  async importSql() {
    const f = await Files.pick('.sql,.txt');
    if (!f) return;
    let n = 0;
    if (attempt(() => { n = App.db.importSql(new TextDecoder().decode(f.bytes)); })) {
      App.changed(true);
      toast(`${n} statements from ${f.name} were run.`);
    }
  },

  async importCsv() {
    const f = await Files.pick('.csv,.tsv,.txt');
    if (!f) return;
    let rows = [], columns = [], types = [];
    const tables = App.db.objects().filter(o => o.type === 'table' && o.kind === 'table' && o.name !== 'sqlite_sequence').map(o => o.name);
    const text = () => new TextDecoder(encoding.value).decode(f.bytes);
    const refresh = () => {
      try {
        const all = Csv.parse(text(), delimiter.value);
        if (!all.length) throw new Error('The file is empty.');
        const width = Math.max(...all.map(r => r.length));
        rows = header.input.checked ? all.slice(1) : all;
        const used = new Set();
        columns = Array.from({ length: width }, (_, i) => {
          const base = (header.input.checked && all[0][i]?.trim()) || `field${i + 1}`;
          let name = base;
          for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}`;   // names must be unique
          used.add(name.toLowerCase());
          return name;
        });
        types = columns.map((_, i) => Csv.inferType(rows.map(r => r[i] ?? '')));
        const grid = new Grid();
        grid.setColumns(columns.map((name, i) => ({ name: `${name} : ${types[i]}` })));
        grid.setRows(rows.slice(0, 8).map(r => columns.map((_, i) => r[i] ?? null)));
        preview.replaceChildren(el('p', {}, `${rows.length.toLocaleString('en')} rows, ${width} columns. First rows:`), grid.node);
      } catch (e) { rows = []; columns = []; preview.replaceChildren(el('p', { class: 'dialog-error' }, e.message)); }
    };
    const target = select([['', 'New table'], ...tables.map(t => [t, `Add to ${t}`])], '', v => { nameField.hidden = !!v; }, { id: 'csvTarget' });
    const name = el('input', { type: 'text', id: 'csvName', value: f.name.replace(/\.[^.]*$/, '') });
    const nameField = field('Table name', name);
    const delimiter = select([[',', 'Comma'], [';', 'Semicolon'], ['\t', 'Tab'], ['|', 'Pipe']], Csv.detectDelimiter(new TextDecoder().decode(f.bytes)), refresh);
    const encoding = select([['utf-8', 'UTF-8'], ['windows-1254', 'Windows-1254 (Turkish)'], ['iso-8859-1', 'ISO-8859-1'], ['utf-16le', 'UTF-16']], 'utf-8', refresh);
    const header = check('First row has the column names', true, { onchange: refresh });
    const nulls = check('Empty fields become NULL', true);
    const preview = el('div', { class: 'preview' });
    refresh();
    const done = await dialog(`Import ${f.name}`, [
      el('div', { class: 'fields' }, field('Import into', target), nameField, field('Separator', delimiter), field('Encoding', encoding)),
      header.node, nulls.node, preview
    ], {
      ok: 'Import', wide: true,
      onOk: () => {
        if (!columns.length) throw new Error('There is nothing to import.');
        const options = { emptyAsNull: nulls.input.checked };
        if (!target.value) {
          if (!name.value.trim()) throw new Error('Give the new table a name.');
          App.db.importCsv(name.value.trim(), columns, rows, { ...options, types });
          return;
        }
        // Existing table: match by name when the header fits, otherwise by position.
        const own = App.db.describe(target.value).columns.filter(c => !c.generated).map(c => c.name);
        const byName = columns.every(c => own.some(o => o.toLowerCase() === c.toLowerCase()));
        if (!byName && columns.length !== own.length) throw new Error(`The file has ${columns.length} columns, but ${target.value} has ${own.length}.`);
        App.db.importCsv(target.value, byName ? columns : own, rows, options);
      }
    });
    if (done) { App.changed(true); toast(`${rows.length.toLocaleString('en')} rows imported.`); }
  },

  async exportTable(kind) {
    const names = App.db.objects().filter(o => ['table', 'view'].includes(o.type) && o.kind !== 'shadow').map(o => o.name);
    if (!names.length) { toast('There is no table to export yet.', true); return; }
    const table = select(names, App.browse.table);
    if (!await dialog(`Export table as ${kind.toUpperCase()}`, field('Table or view', table), { ok: 'Export' })) return;
    const { info, rows } = App.db.browse(table.value, { limit: Infinity });
    Files.exportRows(kind, table.value, info.columns.map(c => c.name), rows);
  },

  exportRows(kind, name, columns, rows) {
    const text = kind === 'csv' ? '\uFEFF' + Csv.stringify(columns, rows, Database.text) : Database.toJson(columns, rows);
    Files.save(`${name}.${kind}`, text).catch(e => toast(e.message, true));
  }
};
