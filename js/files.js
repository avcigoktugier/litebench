/* files.js - opening and saving files, import and export dialogs, recent files, projects. */
const Files = {
  handle: null,           // set when the browser lets us write back to the opened file (Chrome, Edge)
  DB: '.db,.sqlite,.sqlite3,.db3,.s3db,.sl3',

  /** Lets the user choose a file. Resolves to {name, bytes} or null; with `many` to a list. */
  pick(accept, many = false) {
    return new Promise(resolve => {
      const input = $('#picker');
      input.value = ''; input.accept = accept; input.multiple = many;
      input.onchange = async () => { const all = await Promise.all([...input.files].map(Files.read)); resolve(many ? all : all[0] || null); };
      input.oncancel = () => resolve(many ? [] : null);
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
  saveSafely: (name, data) => Files.save(name, data).catch(e => toast(e.message, true)),

  async pickDatabase() {
    if (window.showOpenFilePicker) {
      try {
        const [handle] = await showOpenFilePicker();
        return { ...await Files.read(await handle.getFile()), handle };
      } catch (e) { if (e.name === 'AbortError') return null; }    // otherwise the picker is blocked, for example in a frame
    }
    const f = await Files.pick(Files.DB);
    return f && { ...f, handle: null };
  },

  /** Writes the database to the file it came from, or else as a download. Returns what happened, for the message. */
  async saveDatabase(db, asNew = false) {
    let bytes = db.toBytes();
    if (App.password) bytes = await Cipher.encrypt(bytes, App.password, App.cipher);
    if (asNew) {
      Files.handle = null;
      if (window.showSaveFilePicker) {
        try { Files.handle = await showSaveFilePicker({ suggestedName: db.name }); db.name = Files.handle.name; Recent.add(Files.handle); }
        catch (e) { if (e.name === 'AbortError') return null; }
      }
      if (!Files.handle) {
        const name = el('input', { type: 'text', id: 'saveName', value: db.name });
        if (!await dialog(T('Save database as'), field(T('File name'), name), { ok: T('Save') })) return null;
        db.name = name.value.trim() || db.name;
      }
    }
    if (Files.handle) {
      const out = await Files.handle.createWritable();     // the browser asks for permission here
      await out.write(bytes);
      await out.close();
      return T`Saved to ${db.name}.`;
    }
    await Files.save(db.name, bytes);
    return T`${db.name} was saved as a download.`;
  },

  // ---------------------------------------------------------------- import

  async importSql() {
    const f = await Files.pick('.sql,.txt');
    if (f) Files.runSqlFile(f);
  },
  async runSqlFile(f) {
    const into = select([['here', T`The open database (${App.db.name})`], ['new', T('A new database')]], 'here', null, { id: 'sqlTarget' });
    if (!await dialog(T`Import ${f.name}`, field(T('Run the SQL in'), into), { ok: T('Import') })) return;
    const text = new TextDecoder().decode(f.bytes);
    if (into.value === 'new') { await App.replace(() => { const db = new Database(App.SQL, null, f.name.replace(/\.\w+$/, '') + '.db'); db.importSql(text); return db; }); return; }
    let n = 0;
    if (attempt(() => { n = App.db.importSql(text); })) { App.changed(true); toast(T`${n} statements from ${f.name} were run.`); }
  },

  async importTable() { for (const f of await Files.pick('.csv,.tsv,.txt,.xlsx,.json', true)) await Files.importFile(f); },
  async importClipboard() {
    const area = el('textarea', { id: 'pasted', rows: 8, placeholder: T('Paste rows here, for example from Excel') });
    try { area.value = await navigator.clipboard.readText(); } catch { /* the user pastes by hand */ }
    if (await dialog(T('Import from clipboard'), area, { ok: T('Next'), onOk: () => { if (!area.value.trim()) throw new Error(T('There is nothing to import.')); } })) Files.importFile({ name: 'clipboard.csv', bytes: new TextEncoder().encode(area.value) });
  },

  /** CSV, Excel and JSON share one dialog. */
  async importFile(f) {
    const kind = f.name.toLowerCase().match(/\.(xlsx|json)$/)?.[1] || 'csv';
    let rows = [], columns = [], types = [], sheets = null, records = null;
    try {
      if (kind === 'xlsx') { sheets = await Xlsx.read(f.bytes); if (!sheets.length) throw new Error(T('The workbook is empty.')); }
      if (kind === 'json') {
        const data = JSON.parse(new TextDecoder().decode(f.bytes));
        const list = Array.isArray(data) ? data : Object.values(data).find(Array.isArray);
        if (!list?.length || typeof list[0] !== 'object') throw new Error(T('The file has no list of objects.'));
        records = list;
      }
    } catch (e) { toast(`${f.name}: ${e.message}`, true); return; }
    const tables = App.db.objects().filter(o => o.type === 'table' && o.kind === 'table' && o.name !== 'sqlite_sequence').map(o => o.name);
    const refresh = () => {
      try {
        let all;
        if (records) {
          const keys = [...new Set(records.flatMap(r => Object.keys(r)))];
          all = [keys, ...records.map(r => keys.map(k => { const v = r[k]; return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : typeof v === 'boolean' ? String(+v) : String(v); }))];
        } else if (sheets) all = sheets[sheet.value].rows;
        else all = Csv.parse(new TextDecoder(encoding.value).decode(f.bytes), separator.value === 'other' ? other.value || ',' : separator.value, quote.value || '\0');
        if (!all.length) throw new Error(T('The file is empty.'));
        otherField.hidden = separator.value !== 'other';
        const width = all.reduce((m, r) => Math.max(m, r.length), 0), hasHeader = records || header.input.checked;
        rows = hasHeader ? all.slice(1) : all;
        if (trim.input.checked) rows = rows.map(r => r.map(v => v.trim()));
        if (decimal.input.checked) rows = rows.map(r => r.map(v => /^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+,\d+$/.test(v) ? v.replace(/\./g, '').replace(',', '.') : v));
        const used = new Set();
        columns = Array.from({ length: width }, (_, i) => {
          let base = (hasHeader && all[0][i]?.trim()) || `field${i + 1}`;
          if (clean.input.checked) base = base.replace(/[^\p{L}\p{N}_]/gu, '_');
          let name = base;
          for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}`;   // names must be unique
          used.add(name.toLowerCase());
          return name;
        });
        types = columns.map((_, i) => detect.input.checked ? Csv.inferType(rows.map(r => r[i] ?? '')) : 'TEXT');
        const grid = new Grid();
        grid.setColumns(columns.map((name, i) => ({ name: `${name} : ${types[i]}` })));
        grid.setRows(rows.slice(0, 8).map(r => columns.map((_, i) => r[i] ?? null)));
        preview.replaceChildren(el('p', {}, T`${rows.length.toLocaleString('en')} rows, ${width} columns. First rows:`), grid.node);
      } catch (e) { rows = []; columns = []; preview.replaceChildren(el('p', { class: 'dialog-error' }, e.message)); }
    };
    const name = el('input', { type: 'text', id: 'csvName', value: f.name.replace(/\.[^.]*$/, '') }), nameField = field(T('Table name'), name);
    const target = select([['', T('New table')], ...tables.map(t => [t, T`Add to ${t}`])], '', v => { nameField.hidden = !!v; }, { id: 'csvTarget' });
    const separator = select([[',', T('Comma')], [';', T('Semicolon')], ['\t', T('Tab')], ['|', T('Pipe')], ['other', T('Other')]], Csv.detectDelimiter(new TextDecoder().decode(f.bytes.subarray(0, 5000))), refresh, { id: 'csvSeparator' });
    const other = el('input', { type: 'text', maxLength: 1, oninput: refresh }), otherField = field(T('Other separator'), other);
    const quote = select([['"', T('Double "')], ["'", T("Single '")], ['', T('None')]], '"', refresh, { id: 'csvQuote' });
    const encoding = select([['utf-8', 'UTF-8'], ['windows-1254', T('Windows-1254 (Turkish)')], ['windows-1252', 'Windows-1252'], ['iso-8859-1', 'ISO-8859-1'], ['utf-16le', 'UTF-16']], 'utf-8', refresh, { id: 'csvEncoding' });
    const sheet = select((sheets || []).map((s, i) => [i, s.name]), 0, v => { name.value = sheets[v].name; refresh(); }, { id: 'xlsxSheet' });
    if (sheets?.length > 1) name.value = sheets[0].name;
    const header = check(T('First row has the column names'), true, { onchange: refresh }), trim = check(T('Remove spaces around values'), kind === 'csv', { onchange: refresh });
    const detect = check(T('Detect numbers'), true, { onchange: refresh }), decimal = check(T('Decimal comma (1.234,5)'), false, { onchange: refresh }), clean = check(T('Only letters and digits in column names'), false, { onchange: refresh });
    const empty = select([['null', 'NULL'], ['default', T('Default of the column')], ['text', T('Empty text')]], 'null', null, { id: 'csvEmpty' });
    const conflict = select([['ABORT', T('Stop the import')], ['IGNORE', T('Skip the row')], ['REPLACE', T('Replace the old row')]], 'ABORT', null, { id: 'csvConflict' });
    const missing = check(T('Stop when a required value is missing'), false), preview = el('div', { class: 'preview' });
    refresh();
    let added = 0;
    const done = await dialog(T`Import ${f.name}`, [
      el('div', { class: 'fields' }, field(T('Import into'), target), nameField, sheets && field(T('Sheet'), sheet), kind === 'csv' && field(T('Separator'), separator), kind === 'csv' && otherField, kind === 'csv' && field(T('Quote'), quote), kind === 'csv' && field(T('Encoding'), encoding)),
      el('div', { class: 'row wide-gap' }, !records && header.node, trim.node, detect.node),
      el('details', {}, el('summary', {}, T('More options')), el('div', { class: 'fields' }, field(T('Empty fields become'), empty), field(T('If a key exists already'), conflict)), decimal.node, clean.node, missing.node), preview
    ], {
      ok: T('Import'), wide: true,
      onOk: () => {
        if (!columns.length) throw new Error(T('There is nothing to import.'));
        const options = { emptyAs: empty.value, conflict: conflict.value, failOnMissing: missing.input.checked };
        if (!target.value) {
          if (!name.value.trim()) throw new Error(T('Give the new table a name.'));
          added = App.db.importRows(name.value.trim(), columns, rows, { ...options, types });
          return;
        }
        // Existing table: match by name when the header fits, otherwise by position.
        const own = App.db.describe(target.value).columns.filter(c => !c.generated).map(c => c.name);
        const byName = columns.every(c => own.some(o => o.toLowerCase() === c.toLowerCase()));
        if (!byName && columns.length !== own.length) throw new Error(T`The file has ${columns.length} columns, but ${target.value} has ${own.length}.`);
        added = App.db.importRows(target.value, byName ? columns : own, rows, options);
      }
    });
    if (done) { App.changed(true); toast(T`${added.toLocaleString('en')} of ${rows.length.toLocaleString('en')} rows imported.`); }
  },

  // ---------------------------------------------------------------- export

  /** Ticks for a list of names. */
  chooser(names, chosen) {
    const boxes = names.map(n => check(Database.label(n), chosen.includes(n), { value: n }));
    const all = on => boxes.forEach(b => { b.input.checked = on; });
    return { node: el('div', {}, el('div', { class: 'row' }, button(T('Select all'), () => all(true)), button(T('Select none'), () => all(false))), el('div', { class: 'column-list' }, boxes.map(b => b.node))), get: () => names.filter((_, i) => boxes[i].input.checked) };
  },

  async exportTables(kind) {
    const names = App.db.tableNames();
    if (!names.length) { toast(T('There is no table to export yet.'), true); return; }
    const list = Files.chooser(names, [Browse.table && App.tab === Browse ? Browse.table : Structure.selected?.name && names.includes(Structure.selected.name) ? Structure.selected.name : names[0]]);
    const header = check(T('Column names in the first line'), true), pretty = check(T('Pretty print'), true), bom = check(T('Mark as UTF-8 for Excel'), true);
    const separator = select([[',', T('Comma')], [';', T('Semicolon')], ['\t', T('Tab')], ['|', T('Pipe')]], ',', null, { id: 'outSeparator' }), quote = select([['"', T('Double "')], ["'", T("Single '")]], '"'), lines = select([['\r\n', T('Windows')], ['\n', T('Linux, macOS')]], '\r\n');
    const label = { csv: 'CSV', json: 'JSON', xlsx: T('Excel') }[kind];
    const ok = await dialog(T`Export tables as ${label}`, [list.node, kind === 'csv' && el('div', { class: 'fields' }, field(T('Separator'), separator), field(T('Quote'), quote), field(T('Line ends'), lines)), kind === 'csv' && header.node, kind === 'csv' && bom.node, kind === 'json' && pretty.node,
      kind !== 'xlsx' && el('p', { class: 'hint' }, T('Several tables are saved as one .zip file.'))].filter(Boolean), { ok: T('Export'), onOk: () => { if (!list.get().length) throw new Error(T('Tick at least one table.')); } });
    if (!ok) return;
    attempt(() => {
      const tables = list.get().map(n => { const { info, rows } = App.db.browse(n, { limit: Infinity }); return { name: Database.label(n), columns: info.columns.map(c => c.name), rows }; });
      if (kind === 'xlsx') { Files.saveSafely(`${tables.length > 1 ? App.db.name.replace(/\.\w+$/, '') : tables[0].name}.xlsx`, Xlsx.write(tables)); return; }
      const files = tables.map(t => [`${t.name}.${kind}`, kind === 'csv' ? (bom.input.checked ? '\uFEFF' : '') + Csv.stringify(t.columns, t.rows, Database.text, { delimiter: separator.value, quote: quote.value, newline: lines.value, header: header.input.checked }) : Database.toJson(t.columns, t.rows, pretty.input.checked)]);
      if (files.length === 1) Files.saveSafely(...files[0]); else Files.saveSafely(App.db.name.replace(/\.\w+$/, '') + `-${kind}.zip`, Xlsx.zip(files));
    });
  },

  async exportSql() {
    const names = App.db.tableNames({ views: false, all: false }).filter(n => n !== 'sqlite_sequence'), list = Files.chooser(names, names);
    const what = select([['both', T('Structure and rows')], ['schema', T('Structure only')], ['data', T('Rows only')]], 'both', null, { id: 'sqlWhat' });
    const cols = check(T('Write column names in INSERT'), true), multi = check(T('Several rows per INSERT'), false), exists = select([['', T('Stop with an error')], ['keep', T('Keep it (IF NOT EXISTS)')], ['drop', T('Replace it (DROP before CREATE)')]], '', null, { id: 'sqlExists' });
    if (!await dialog(T('Export as SQL'), [list.node, field(T('Export'), what), field(T('If a table exists already'), exists), cols.node, multi.node], { ok: T('Export') })) return;
    attempt(() => Files.saveSafely(App.db.name.replace(/\.\w+$/, '') + '.sql', App.db.dump({
      only: list.get().length === names.length ? null : list.get(), schema: what.value !== 'data', data: what.value !== 'schema', names: cols.input.checked, multi: multi.input.checked ? 100 : 1, ifNotExists: exists.value === 'keep', drop: exists.value === 'drop'
    })));
  },

  exportRows(kind, name, columns, rows) {
    Files.saveSafely(`${name}.${kind}`, kind === 'csv' ? '\uFEFF' + Csv.stringify(columns, rows, Database.text) : kind === 'xlsx' ? Xlsx.write([{ name, columns, rows }]) : Database.toJson(columns, rows));
  },

  // ---------------------------------------------------------------- projects

  /** A project keeps the database together with the SQL editors and the view settings. */
  async saveProject() {
    const include = check(T('Put the database inside the project file'), true);
    if (!await dialog(T('Save project'), [el('p', {}, T('A project remembers your SQL editors, filters, sorting, formats and diagram.')), include.node], { ok: T('Save') })) return;
    attempt(() => {
      if (include.input.checked && App.db.pending) throw new Error(T('Write or revert the pending changes first.'));
      if (include.input.checked && App.password) throw new Error(T('An encrypted database is not put into a project file, because it would be readable there.'));
      let data = null;
      if (include.input.checked) { data = ''; const b = App.db.toBytes(); for (let i = 0; i < b.length; i += 32768) data += String.fromCharCode(...b.subarray(i, i + 32768)); data = btoa(data); }
      const project = { litebench: 1, name: App.db.name, data, editors: Execute.editors.map(({ name, text }) => ({ name, text })), browse: Browse.state(), diagram: Diagram.places, plot: Dock.plot };
      Files.saveSafely(App.db.name.replace(/\.\w+$/, '') + '.lbproj', JSON.stringify(project));
    });
  },
  async openProject(f) {
    f ||= await Files.pick('.lbproj,.json');
    if (!f) return;
    let p;
    if (!attempt(() => { p = JSON.parse(new TextDecoder().decode(f.bytes)); if (!p.litebench) throw new Error(T('This is not a LiteBench project.')); })) return;
    if (p.data && !await App.replace(() => new Database(App.SQL, Uint8Array.from(atob(p.data), c => c.charCodeAt(0)), String(p.name)))) return;
    attempt(() => {
      Execute.editors = []; (p.editors?.length ? p.editors : [{ name: 'SQL 1', text: '' }]).forEach(e => Execute.add(String(e.name), String(e.text)));
      Browse.restore(p.browse); Diagram.places = p.diagram || {}; Object.assign(Dock.plot, p.plot);
      App.changed(true);
      toast(p.data ? T('Project opened.') : T`Project opened. Now open the database ${p.name}.`);
    });
  }
};

/** Recently opened files. Browsers with file access let us keep a link to the file itself. */
const Recent = {
  store(mode, action) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('litebench', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('recent', { keyPath: 'name' });
      open.onerror = () => reject(open.error);
      open.onsuccess = () => { const r = action(open.result.transaction('recent', mode).objectStore('recent')); r.onsuccess = () => { resolve(r.result); open.result.close(); }; r.onerror = () => reject(r.error); };
    });
  },
  add(handle) { if (handle) Recent.store('readwrite', s => s.put({ name: handle.name, handle, time: Date.now() })).catch(() => {}); },
  async dialog() {
    let list = [];
    try { list = (await Recent.store('readonly', s => s.getAll())).sort((a, b) => b.time - a.time).slice(0, Prefs.recentFiles); } catch { /* no storage */ }
    if (!list.length) { toast(T('No recent files. Files opened with the Open button in Chrome or Edge appear here.')); return; }
    dialog(T('Recent files'), el('div', { class: 'choices' }, list.map(r => button(`${r.name}, ${new Date(r.time).toLocaleString('en-GB')}`, async () => {
      $('dialog').close();
      try {
        if (await r.handle.requestPermission({ mode: 'read' }) !== 'granted') return;
        App.openFile({ ...await Files.read(await r.handle.getFile()), handle: r.handle });
      } catch (e) { toast(T`${r.name} cannot be opened: ${e.message}`, true); }
    }))), { ok: T('Done') });
  }
};
