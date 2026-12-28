/* session.js - session recovery: keeps a working copy of the open database in the browser, so that a reload or a crash loses nothing.
   A copy is the database file as it was last written, plus a record of every pending action. The file alone is not enough:
   pending changes live in an open SQLite transaction, and SQLite refuses to copy a database out of one. So the statements of
   each action are recorded while they run, and run again after the reload. They become pending actions again, with Undo and Revert. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined') globalThis.Database ??= require('./database.js');

const Session = {
  // ---------------------------------------------------------------- recording and replaying (no screen needed)

  LOG_LIMIT: 20e6,                 // about 20 MB of statements and values per action
  CHECK_LIMIT: 16 * 2 ** 20,       // larger databases are not read through completely for the check value
  ids: 0,

  /** What an action may depend on besides the database file. Read before every action, so that it runs again under the same rules. */
  settings(db) {
    const s = Object.fromEntries(['foreign_keys', 'recursive_triggers', 'ignore_check_constraints'].map(p => [p, Number(db.value(`PRAGMA ${p}`))]));
    return { ...s, case_sensitive_like: Number(!db.value("SELECT 'a' LIKE 'A'")) };
  },
  applySettings(db, wanted) {
    const now = Session.settings(db);
    for (const p in now) if (wanted[p] !== undefined && wanted[p] !== now[p]) db.db.run(`PRAGMA ${p} = ${Number(wanted[p])}`);
  },

  /** True when SQL calls something that answers differently the second time: chance, counters, functions of the user. */
  unrepeatable(db, sql) {
    const own = Object.keys(db.functions).map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp(`(?<![\\p{L}\\p{N}_])(${['random', 'randomblob', 'changes', 'total_changes', 'last_insert_rowid', ...own].join('|')})["\`\\]]?\\s*(/\\*[^]*?\\*/\\s*)?\\(|\\bOR\\s+FAIL\\b|\\bCONFLICT\\s+FAIL\\b|\\bRAISE\\s*\\(\\s*FAIL\\b`, 'iu').test(sql);
  },

  /** Called by Database.step(): returns fn with a recorder around it. The record stays with the action, in steps[i].redo. */
  record(db, fn) {
    const notes = db.session ??= { early: [], base: null };
    if (!db.pending) notes.early = [];
    else if (db.steps.length >= 200) notes.early.push(...db.steps.map(s => ({ ...s, redo: s.redo })));      // step() joins these now
    if (fn.recorded) return fn;
    const act = () => {
      if (db.baseline) notes.base = db.baseline;             // a PRAGMA may clear the baseline later on
      const raw = db.db, clock = Date.now, schema = () => db.query('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL', [], { log: false }).rows.join('\n');
      const total = () => Number(db.value('SELECT total_changes()'));
      let ops = [], size = 0;
      const keep = (sql, row) => {
        size += 50 + (row ? row.reduce((n, v) => n + (v?.length || 8), 0) : sql.length);
        if (size > Session.LOG_LIMIT) ops = null;
        if (!ops) return;
        const last = ops.at(-1);
        if (row && last?.rows && last.sql === sql) last.rows.push(row); else { size += sql.length; ops.push(row ? { sql, rows: [row] } : { sql }); }
      };
      Object.assign(act, { id: `${clock().toString(36)}-${++Session.ids}`, now: fn.now ?? clock(), settings: Session.settings(db) });
      const before = schema(), start = total(), blocked = db.attached.length > 0 || !!db.value('SELECT count(*) FROM sqlite_temp_master');
      // Only for the time of this call, which nothing can interrupt: the statements are noted, and the clock stands still,
      // so that CURRENT_TIMESTAMP gives the same value when the action runs again.
      Date.now = () => act.now;
      raw.run = (sql, params) => { const r = Object.getPrototypeOf(raw).run.call(raw, sql, params); keep(sql, params && [...params]); return r; };
      raw.prepare = (sql, params) => {
        const st = Object.getPrototypeOf(raw).prepare.call(raw, sql, params), P = Object.getPrototypeOf(st);
        if (/^\s*(SELECT|VALUES|EXPLAIN|PRAGMA[^=]*$)/i.test(sql)) return st;
        let row = params ? [...params] : [], first = true;
        st.bind = values => { row = [...values]; return P.bind.call(st, values); };
        st.reset = () => { first = true; return P.reset.call(st); };
        st.step = () => { const more = P.step.call(st); if (first) { keep(sql, row); first = false; } return more; };    // a statement that fails changes nothing
        return st;
      };
      let result;
      try { result = fn(); } finally { delete raw.run; delete raw.prepare; Date.now = clock; }
      act.changes = total() - start;
      act.ops = ops && !blocked && !Session.unrepeatable(db, [before, schema(), ...ops.map(o => o.sql)].join('\n')) ? ops : null;
      return result;
    };
    act.recorded = true;
    return act;
  },

  /** Runs a recorded action again, as a new pending action. */
  replay(db, { label, time, now, settings, changes, ops }) {
    Session.applySettings(db, settings);
    const fn = () => {
      for (const { sql, rows } of ops) {
        if (!rows) { db.db.run(sql); continue; }
        const st = db.db.prepare(sql);
        try { rows.forEach(r => st.run(r)); } finally { st.free(); }
      }
    };
    fn.now = now;
    db.step(fn, label);
    const step = db.steps.at(-1);
    step.time = new Date(time);
    if (step.redo.changes !== changes) throw new Error(T`${label} changed ${step.redo.changes} rows instead of ${changes}.`);
  },

  /** Gives the database the content of an SQL dump, as one pending action. Used when the actions cannot be repeated one by one. */
  apply(db, script, label) {
    db.step(() => {
      const id = SqlText.ident;
      db.db.run('PRAGMA defer_foreign_keys = ON');
      for (const type of ['trigger', 'view', 'table']) for (const o of db.objects()) if (o.type === type && o.kind !== 'shadow' && o.name !== 'sqlite_sequence') db.db.run(`DROP ${type} ${id(o.name)}`);
      for (const s of SqlText.splitStatements(script)) if (!['BEGIN', 'COMMIT'].includes(s.keyword)) db.query(s.sql, [], { log: false });
      db.db.run('PRAGMA defer_foreign_keys = OFF');
    }, label);
  },

  /** A check value of the whole content: the schema, and sums over every column. SQLite adds them up itself, which is fast. */
  check(db) {
    const objects = db.objects().filter(o => o.kind !== 'shadow'), out = objects.map(o => [o.type, o.name, o.table, o.sql].join('|')).sort();
    for (const o of objects) {
      if (o.type !== 'table') continue;
      const info = db.describe(o.name), names = info.columns.map(c => SqlText.ident(c.name));
      const sums = names.flatMap(n => [`count(${n})`, `total(length(CAST(${n} AS BLOB)))`, `total(unicode(${n}))`, `total(${n})`]);
      if (info.key[0]?.startsWith('_') || ['rowid', 'oid'].includes(info.key[0])) sums.push(`total(${info.key[0]})`);
      for (let i = 0; i < sums.length; i += 400) out.push(o.name + db.query(`SELECT count(*), ${sums.slice(i, i + 400).join(', ')} FROM ${SqlText.ident(o.name)}${o.kind === 'table' ? ' NOT INDEXED' : ''}`, [], { log: false }).rows[0].join());
    }
    return out.join('\n');
  },

  /**
   * Everything needed to build this database again: {meta, base, steps}. base is the file without the pending changes.
   * last: the previous result; its expensive parts are used again when no action was added or taken back since.
   */
  capture(db, last = null) {
    const all = db.pending ? [...db.session.early, ...db.steps] : [], base = db.pending ? db.session.base : db.toBytes();
    const steps = all.map(({ label, time, redo: { id, now, settings, changes, ops } }) => ({ id, label, time: +time, now, settings, changes, ops }));
    const key = steps.map(s => s.id).join(), same = last && last.key === key && last.base === base;
    const whole = !steps.length ? null : same ? last.meta.script : steps.some(s => !s.ops) ? db.dump({ rowids: true }) : null;
    const check = !steps.length || base.length > Session.CHECK_LIMIT ? null : same ? last.meta.check : Session.check(db);
    return { key, base, steps, meta: { name: db.name, time: Date.now(), unsaved: db.unsaved, steps: steps.map(s => s.id), count: steps.length, script: whole, check, settings: Session.settings(db), numbers: ['user_version', 'application_id'].map(p => Number(db.pragma(p))) } };
  },

  /**
   * Builds a database from a capture. prepare(db) adds functions of the user before the actions run again.
   * Returns {db, lost, joined}. Either all pending actions come back or none: lost is their number when they did not.
   */
  rebuild(SQL, { meta, base, steps }, prepare = () => {}) {
    const open = () => { const db = new Database(SQL, base, meta.name); prepare(db); Session.applySettings(db, meta.settings); db.unsaved = meta.unsaved; return db; };
    let db = open(), lost = 0, joined = false;
    if (meta.count) {
      try {
        db.muted = true;
        if (meta.script !== null) {
          joined = meta.count > 1;
          Session.apply(db, meta.script, joined || !steps[0] ? T`Restored changes (${meta.count})` : steps[0].label);
          if (steps.at(-1)) db.steps.at(-1).time = new Date(steps.at(-1).time);
        }
        else {
          if (steps.length !== meta.count || steps.some(s => !s?.ops)) throw new Error(T('A part of the record is missing.'));
          steps.forEach(s => Session.replay(db, s));
          Session.applySettings(db, meta.settings);
        }
        ['user_version', 'application_id'].forEach((p, i) => { if (Number(db.pragma(p)) !== meta.numbers[i]) db.db.run(`PRAGMA ${p} = ${Number(meta.numbers[i])}`); });
        if (meta.check !== null && Session.check(db) !== meta.check) throw new Error(T('The content is not the same.'));
        db.muted = false;
      } catch (e) {                       // never show half of the changes: start again from the written state
        console.warn(T('Session recovery:'), e.message);
        db.close(); db = open(); lost = meta.count; joined = false;
      }
    }
    return { db, lost, joined };
  },

  // ---------------------------------------------------------------- the copy in the browser

  SIZE_LIMIT: 50 * 2 ** 20,        // the copy is written again after every Write Changes; beyond this the page would stutter, and browsers limit the space
  OLD: 5,                          // copies of closed tabs that are kept
  id: null, store: null, kept: null, last: null, stored: null, seen: null, paused: null, told: null, timer: 0, cost: 0, bar: null, restored: null,

  /** Opens the storage. Every tab has its own copy, and holds a lock that tells other tabs that the copy is in use. */
  connect() {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('litebench-session', 1);
      open.onupgradeneeded = () => { open.result.createObjectStore('meta'); open.result.createObjectStore('parts'); };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => { open.result.onversionchange = () => { open.result.close(); Session.store = null; }; resolve(open.result); };
    });
  },
  lock(id) {
    if (!navigator.locks) return Promise.resolve(true);
    return new Promise(resolve => navigator.locks.request('litebench-session-' + id, { ifAvailable: true }, lock => { resolve(!!lock); return lock && new Promise(() => {}); }).catch(() => resolve(true)));
  },
  read: (store, action) => new Promise((resolve, reject) => { const r = action(Session.store.transaction(store).objectStore(store)); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }),
  /** action(meta, parts) puts and deletes; either all of it is stored or nothing. */
  write(action) {
    return new Promise((resolve, reject) => {
      const t = Session.store.transaction(['meta', 'parts'], 'readwrite');
      t.oncomplete = resolve; t.onabort = t.onerror = () => reject(t.error || new Error(T('The browser stopped the storage.')));
      action(t.objectStore('meta'), t.objectStore('parts'));
      t.commit?.();                                       // do not wait: the page may be closing
    });
  },
  remove(id) { return Session.write((meta, parts) => { meta.delete(id); parts.delete(IDBKeyRange.bound([id], [id, []])); }); },

  /** Finds the copy that belongs to this tab: its own after a reload, otherwise the newest one that no other tab uses. */
  async find() {
    Session.store = await Session.connect();
    let own = null;
    try { own = sessionStorage.getItem('litebench-session-id'); } catch { /* blocked: this tab is then always a new one */ }
    // A page that was just reloaded, closed or crashed may need a moment to let go of its lock.
    const patient = async id => {
      for (let i = 0; i < 6; i++) { if (await Session.lock(id)) return true; await new Promise(r => setTimeout(r, 50)); }
      return false;
    };
    if (own && await patient(own)) return Session.adopt(own);
    if (!own) {
      const [ids, metas] = [await Session.read('meta', s => s.getAllKeys()), await Session.read('meta', s => s.getAll())];
      const list = ids.map((id, i) => ({ id, time: metas[i].time })).sort((a, b) => b.time - a.time);
      let found = null;
      for (const [i, c] of list.entries()) {
        if (found && i < Session.OLD) continue;
        if (!await (i ? Session.lock(c.id) : patient(c.id))) continue;
        if (found) await Session.remove(c.id); else found = c.id;
      }
      if (found) return Session.adopt(found);
    }
    return Session.fresh();
  },
  /** A new, empty place for this tab. */
  async fresh() {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await Session.lock(id);
    Session.adopt(id);
  },
  adopt(id) { Session.id = id; try { sessionStorage.setItem('litebench-session-id', id); } catch { /* see find() */ } },

  /** Reopens the database of the last visit as App.db. Resolves to true when there was one. Never throws. */
  async restore() {
    let late = false;
    const work = async () => {
      await Session.find();
      if (late) { await Session.fresh(); return false; }                            // the sample is open by now: leave the copy alone
      const meta = await Session.read('meta', s => s.get(Session.id));
      if (!meta) return false;
      const part = name => Session.read('parts', s => s.get([Session.id, name]));
      const base = await part('base'), steps = await Promise.all(meta.steps.map(part));
      if (late) { await Session.fresh(); return false; }
      let result;
      try {
        result = Session.rebuild(App.SQL, { meta, base, steps }, db => {
          const { sqlOnOpen } = Prefs;                    // it ran when the file was opened, and its changes are in the copy
          try { Prefs.sqlOnOpen = SqlText.splitStatements(sqlOnOpen).filter(s => s.keyword === 'PRAGMA').map(s => s.sql).join(';\n'); Prefs.setUp(db); } finally { Prefs.sqlOnOpen = sqlOnOpen; }
        });
      } catch (e) {                                       // not even the written state can be opened
        await Session.remove(Session.id);
        toast(T`The saved copy of ${meta.name} is damaged and cannot be opened: ${e.message}`, true);
        return false;
      }
      App.db = Session.kept = result.db;
      Session.restored = { ...result, meta };
      return true;
    };
    try {
      return await Promise.race([work(), new Promise((_, reject) => setTimeout(() => { late = true; reject(new Error(T('The storage does not answer.'))); }, 5000))]);
    } catch (e) {
      console.warn(T('Session recovery:'), e.message || e);
      if (Session.id) await Session.fresh();              // whatever is stored there may still be readable next time
      return false;
    }
  },

  /** The second half of restore(), when the screen is ready: the same tab, table and filters as before, and a notice. */
  show() {
    addEventListener('pagehide', () => Session.save());
    document.addEventListener('visibilitychange', () => { if (document.hidden && Session.timer) Session.save(); });
    if (!Session.restored) return;
    const { db, lost, joined, meta } = Session.restored, n = meta.count, many = n === 1 ? T('change') : T('changes');
    Session.restored = null;
    try {
      const v = JSON.parse(meta.view);
      Browse.restore(v.windows || { table: v.table, settings: v.browse }); Structure.selected = v.selected; Diagram.places = v.places; Object.assign(Dock.plot, v.plot);
      Pragmas.likeState = !!meta.settings.case_sensitive_like;
      App.show(App.views[v.view] || App.views.find(x => x.title === v.tab) || Structure);
      if (App.tab === Browse && v.offset) { Browse.offset = v.offset; Browse.load(true); }
    } catch (e) { console.warn(T('Session recovery:'), e.message); App.show(Structure); }
    const text = [
      n && !lost && (joined ? T`Its ${n} pending changes are back as one action: undo, write or revert them together.` : T`${n} pending ${many} ${n === 1 ? T('is') : T('are')} back too.`),
      lost && T`${lost} ${many} that ${n === 1 ? T('was') : T('were')} not written could not be brought back. You see the last written state.`,
      meta.linked && T('Write Changes now saves a download, because the link to the file is not kept.'),
      meta.attached && T('Attached databases have to be attached again.')
    ].filter(Boolean).join(' ');
    Session.bar = el('section', { class: 'session-notice', 'aria-label': T('Saved session') },
      el('p', { role: 'status' }, el('strong', {}, T`${db.name} was reopened.`), T` Saved ${window.desktop ? T('on this computer') : T('in this browser')} on ${new Date(meta.time).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}. ${text}`),
      el('div', { class: 'row' }, button(T('Open the sample instead'), () => App.replace(App.sample)), button(T('Close'), () => Session.hide(), { class: 'plain' })));
    if (lost) Session.bar.classList.add('lost');
    $('header').after(Session.bar);
  },
  hide() { Session.bar?.remove(); Session.bar = null; },

  /** Why the open database gets no copy, or '' when it does. */
  refusal(db) {
    if (App.password) return 'encrypted';
    if (db.readOnly) return 'read-only';
    if (Session.paused === db) return 'forgotten';
    if (db.untouched && db.untouched === db.fingerprint()) return 'sample';
    if (!db.pending && !db.value('SELECT count(*) FROM sqlite_master')) return 'empty';
    return Number(db.pragma('page_count')) * Number(db.pragma('page_size')) > Session.SIZE_LIMIT ? 'large' : '';
  },

  /** Called whenever something may have changed. Waits for a pause, longer when saving is slow. */
  touch() {
    if (!Session.store || !App.db) return;
    if (Session.seen !== App.db) { if (Session.seen) Session.hide(); Session.seen = App.db; }
    clearTimeout(Session.timer);
    if (App.password) Session.save();                     // a readable copy must not stay a moment longer
    else Session.timer = setTimeout(() => Session.save(), Math.max(600, Session.cost * 10));
  },

  /** Writes the copy. Everything up to the storage requests happens at once, because the page may be closing. */
  save() {
    clearTimeout(Session.timer); Session.timer = 0;
    const { db } = App;
    if (!Session.store || !db) return;
    const t0 = performance.now();
    try {
      const why = Session.refusal(db);
      if (why) { Session.drop(); Session.tell(db, why); return; }
      const now = Session.capture(db, Session.last?.db === db ? Session.last : null), { id, stored } = Session;
      Object.assign(now.meta, { linked: !!Files.handle, attached: db.attached.length, view: JSON.stringify({ view: App.views.indexOf(App.tab), offset: Browse.windows[0].offset, windows: Browse.state(), selected: Structure.selected && { type: Structure.selected.type, name: Structure.selected.name }, places: Diagram.places, plot: Dock.plot }) });
      if (now.meta.script !== null) now.steps.forEach(s => { s.ops = null; });      // the script replaces them
      const parts = new Map([['base', now.base], ...now.steps.map(s => [s.id, s])]);
      Session.last = { ...now, db }; Session.stored = parts;
      Session.write((meta, store) => {
        if (!stored) store.delete(IDBKeyRange.bound([id], [id, []]));
        else for (const name of stored.keys()) if (!parts.has(name)) store.delete([id, name]);
        for (const [name, value] of parts) if (!stored?.has(name) || (name === 'base' && stored.get(name) !== value)) store.put(value, [id, name]);
        meta.put(now.meta, id);
      }).then(() => { Session.kept = db; }).catch(e => Session.failed(db, e));
    } catch (e) { Session.failed(db, e); }
    Session.cost = performance.now() - t0;
  },
  failed(db, e) {
    console.warn(T('Session recovery:'), e?.message || e);
    Session.last = Session.stored = null;                 // the next attempt writes everything
    if (Session.kept !== db) Session.remove(Session.id).catch(() => {});             // never bring back the database before this one
    Session.tell(db, 'full');
  },
  /** Deletes the copy of this tab. */
  drop() {
    if (Session.stored?.size === 0) return Promise.resolve();
    Session.last = null; Session.stored = new Map();
    return Session.remove(Session.id).catch(e => { Session.stored = null; console.warn(T('Session recovery:'), e?.message || e); });
  },
  /** Says once per database that it will not survive a reload. */
  tell(db, why) {
    const text = { encrypted: T('This database is encrypted, so no readable copy is kept for the next start. Write your changes before you close the page.'),
      large: T`This database is larger than ${Session.SIZE_LIMIT / 2 ** 20} MB, so no copy is kept for the next start. Write your changes before you close the page.`,
      full: T('The browser could not keep a copy of this database. Write your changes before you close the page.') }[why];
    if (!text || (Session.told?.db === db && Session.told.why === why)) return;
    Session.told = { db, why };
    toast(text);
  },

  /** Deletes every copy that no other tab is using, and keeps none of the open database until it is opened again. */
  async forget() {
    clearTimeout(Session.timer); Session.timer = 0;
    if (!Session.store) { toast(T('There is no saved session.')); return; }
    Session.paused = App.db;
    try {
      Session.stored = null;
      await Session.remove(Session.id); Session.last = null; Session.stored = new Map();
      for (const id of await Session.read('meta', s => s.getAllKeys())) if (id !== Session.id && await Session.lock(id)) await Session.remove(id);
      Session.hide();
      toast(T('The saved session was deleted. The open database is not kept for the next start any more.'));
    } catch (e) { toast(T('The saved session could not be deleted: ') + e.message, true); }
  }
};
Database.recorder = Session.record;
if (typeof module !== 'undefined') module.exports = Session;
