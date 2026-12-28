/* practiceset.js - exercise sets written by a teacher: the set file, the second database, the result file.
   PracticeSet is the model and needs no screen, PracticeDesk below is the screen inside Tools, SQL practice. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined') { globalThis.Practice = require('./practice.js'); globalThis.Analysis = require('./analysis.js'); }

const PracticeSet = {
  LIMIT: { file: 60e6, database: 20e6, result: 5e6, exercises: 200, columns: 100, title: 120, text: 4000, sql: 20000, rows: 60000 },
  quiet: { log: false },

  // ---------------------------------------------------------------- small helpers

  /** Exercises get a new id when their solution changes, so an old success never counts for a new question. */
  newId: prefix => prefix + '-' + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join(''),

  toBase64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); },
  fromBase64: text => Uint8Array.from(atob(text), c => c.charCodeAt(0)),
  /** Keeps a solution from being read by accident in a text editor. This is no protection. */
  veil: sql => [...PracticeSet.toBase64(new TextEncoder().encode(sql))].reverse().join(''),
  unveil: text => new TextDecoder('utf-8', { fatal: true }).decode(PracticeSet.fromBase64([...text].reverse().join(''))),

  random(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }; },
  shuffle(list, random) { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; },

  /** true when the statement changes rows, false when it shows them. Everything else is refused, for example ATTACH or DROP. */
  changes(sql) {
    const list = SqlText.splitStatements(sql);
    if (list.length !== 1) throw new Error(list.length ? T('the solution must be one statement.') : T('the solution is missing.'));
    const { keyword } = list[0];
    if (['SELECT', 'VALUES'].includes(keyword)) return false;
    if (['INSERT', 'UPDATE', 'DELETE', 'REPLACE'].includes(keyword)) return true;
    if (keyword !== 'WITH') throw new Error(T('the solution must be a SELECT, INSERT, UPDATE or DELETE.'));
    return PracticeSet.outside(list[0].sql).some((t, i, a) => ['INSERT', 'UPDATE', 'DELETE'].includes(t.word) || (t.word === 'REPLACE' && a[i + 1]?.word === 'INTO'));
  },
  /** The words of a statement that stand outside of all brackets. */
  outside(sql) {
    let depth = 0;
    return SqlText.tokenize(sql).filter(t => { if (t.text === '(') depth++; if (t.text === ')') depth--; return depth === 0 && t.kind === 'keyword'; }).map(t => ({ word: t.text.toUpperCase(), start: t.start }));
  },

  // ---------------------------------------------------------------- the databases of a set

  /** Opens one database of a set and remembers which rows it has, see state(). */
  open(SQL, bytes, name = 'set.db') {
    if (bytes.length > PracticeSet.LIMIT.database) throw new Error(T`The database is larger than ${PracticeSet.LIMIT.database / 1e6} MB.`);
    let db;
    try { db = new Database(SQL, bytes, name); db.muted = true; if (db.value('PRAGMA quick_check(1)') !== 'ok') throw new Error(T('damaged')); }
    catch { try { db?.close(); } catch { /* was never open */ } throw new Error(T('The database in it is damaged.')); }
    PracticeSet.known.set(db, PracticeSet.tablesOf(db).map(name => {
      const { columns } = db.describe(name), pk = columns.filter(c => c.pk), at = pk.length === 1 && pk[0].type.toUpperCase() === 'INTEGER' ? columns.indexOf(pk[0]) : -1;
      return { name, at, ids: new Set(at < 0 ? [] : db.query(`SELECT ${SqlText.ident(pk[0].name)} FROM ${SqlText.ident(name)}`, [], PracticeSet.quiet).rows.flat()) };
    }));
    return db;
  },
  known: new WeakMap(),
  tablesOf: db => db.objects().filter(o => o.type === 'table' && o.kind !== 'shadow' && o.name !== 'sqlite_sequence').map(o => o.name),

  /** A copy without the remains of deleted rows: a set file goes to other people. */
  clean(SQL, bytes) {
    const db = new Database(SQL, bytes);
    try { db.db.run('VACUUM'); return db.db.export(); } finally { db.close(); }
  },

  /**
   * All rows of all tables: this is what an answer that changes data is judged by. Two things may differ between right answers and are
   * left out: the automatic number of a row that is new (unless `exact`), and a time that is now, for example from CURRENT_TIMESTAMP.
   */
  state(db, exact) {
    const now = Date.now(), close = t => Math.abs(t - now) < 120000;
    const value = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d/.test(v) && (close(Date.parse(v.slice(0, 19).replace(' ', 'T') + 'Z')) || close(Date.parse(v.slice(0, 19).replace(' ', 'T')))) ? 'now' : v;
    return PracticeSet.known.get(db).map(({ name, at, ids }) => db.query(`SELECT * FROM ${SqlText.ident(name)}`, [], PracticeSet.quiet).rows
      .map(r => r.map((v, i) => i === at && !exact && !ids.has(v) ? 'new' : value(v))));
  },

  /** An exercise in the form that Practice.check understands. */
  ready(e, db) {
    const statement = SqlText.splitStatements(e.solution)[0];
    return {
      ...e, ordered: e.ordered ? 0 : undefined, columns: e.change ? undefined : e.columns, tables: PracticeSet.known.get(db).map(t => t.name), state: d => PracticeSet.state(d, e.ids),
      answer: async (d, run) => {
        try {
          const { rows } = await run(statement, d);
          if (d.pending) throw new Error(T('it changes rows'));
          return rows;
        } catch (x) { throw x.stopped ? x : new Error(T`The solution stored in this set does not work: ${x.message}`); }
      }
    };
  },

  /** Solutions run on both databases, so both need the same tables and columns. */
  sameTables(a, b) {
    const list = db => new Map(PracticeSet.tablesOf(db).map(t => [t, db.describe(t).columns.map(c => c.name).join(', ')])), B = list(b);
    for (const [t, columns] of list(a)) {
      if (!B.has(t)) throw new Error(T`The second database has no table ${t}.`);
      if (B.get(t) !== columns) throw new Error(T`The table ${t} has other columns in the second database.`);
    }
  },

  // ---------------------------------------------------------------- a second database, made from the first

  /** Reads all tables with their links, declared or evident from the names. */
  read(db) {
    const q = (sql, p) => db.query(sql, p, PracticeSet.quiet).rows, id = SqlText.ident;
    const tables = db.objects().filter(o => o.type === 'table' && o.kind === 'table' && o.name !== 'sqlite_sequence').map(({ name }) => {
      const info = db.describe(name), k = info.key.length, names = info.columns.map(c => c.name.toLowerCase());
      const all = k ? q(`SELECT ${[...info.key, ...info.columns.map(c => id(c.name))].join(', ')} FROM ${id(name)}`) : [];
      const unique = new Set(q('SELECT i.name FROM pragma_index_list(?) l, pragma_index_info(l.name) i WHERE l."unique"', [name]).flat());
      return { name, info, names, keys: all.map(r => r.slice(0, k)), rows: all.map(r => r.slice(k)), pk: info.columns.filter(c => c.pk).sort((a, b) => a.pk - b.pk).map(c => info.columns.indexOf(c)),
        fixed: new Set(info.columns.map((c, i) => c.pk || c.generated || unique.has(c.name) ? i : -1).filter(i => i >= 0)) };
    });
    const links = [], lower = s => String(s).toLowerCase();
    for (const child of tables) {
      const groups = new Map();
      for (const [n, table, from, to, seq] of q('SELECT id, "table", "from", "to", seq FROM pragma_foreign_key_list(?) ORDER BY id, seq', [child.name])) {
        const parent = tables.find(t => lower(t.name) === lower(table));
        if (!parent) continue;
        if (!groups.has(n)) groups.set(n, { child, parent, from: [], to: [] });
        groups.get(n).from.push(child.names.indexOf(lower(from))); groups.get(n).to.push(to === null ? parent.pk[Number(seq)] : parent.names.indexOf(lower(to)));
      }
      links.push(...groups.values());
      const declared = new Set([...groups.values()].flatMap(g => g.from));
      child.names.forEach((name, i) => {                       // many school databases do not declare their foreign keys
        if (declared.has(i)) return;
        const stem = name.replace(/_?id$/, ''), fits = t => t.pk.length === 1 && !(t === child && t.pk[0] === i) && child.rows.some(r => r[i] !== null)
          && (t === child ? /parent|manager|boss|superior|reports/.test(name) : (name === t.names[t.pk[0]] && name !== 'id') || (stem !== name && stem.length > 2 && lower(t.name).startsWith(stem.slice(0, Math.max(3, stem.length - 1)))));
        const parent = tables.find(t => { if (!fits(t)) return false; const ids = new Set(t.rows.map(r => Practice.key([r[t.pk[0]]]))); return child.rows.every(r => r[i] === null || ids.has(Practice.key([r[i]]))); });
        if (parent) links.push({ child, parent, from: [i], to: [parent.pk[0]] });
      });
    }
    for (const l of links) if (l.child === l.parent) l.from.forEach(i => l.child.fixed.add(i));       // a tree must not become a circle
    return { tables, links };
  },

  /**
   * Does something in the rows say that two columns belong together? Then their values stay side by side, although no constraint asks for it:
   * one decides the other (city and postcode), one is never smaller (lent and returned), or both are empty together.
   */
  related(rows, a, b) {
    const n = rows.length, key = i => rows.map(r => Practice.key([r[i]])), A = key(a), B = key(b), empty = i => rows.map(r => String(r[i] === null)), nA = empty(a), nB = empty(b);
    const decides = (X, Y) => {
      const seen = new Map(), counts = new Map();
      let repeats = 0;
      for (let i = 0; i < n; i++) {
        counts.set(Y[i], (counts.get(Y[i]) || 0) + 1);
        if (X[i] === '[null]') continue;
        if (!seen.has(X[i])) seen.set(X[i], Y[i]); else if (seen.get(X[i]) !== Y[i]) return false; else repeats++;
      }
      const luck = [...counts.values()].reduce((s, c) => s + (c / n) ** 2, 0);      // how often two rows agree by chance
      return luck < 1 && luck ** repeats < .2;
    };
    if (decides(A, B) || decides(B, A) || decides(A, nB) || decides(B, nA) || decides(nA, nB)) return true;
    const both = rows.filter(r => r[a] !== null && r[b] !== null).map(r => [r[a], r[b]]), kind = v => typeof v === 'bigint' || typeof v === 'number' ? 'n' : typeof v === 'string' && /^\d{4}-\d/.test(v) ? 'd' : '';
    if (both.length < 5 || !both.every(([x, y]) => kind(x) && kind(x) === kind(y))) return false;
    const apart = (s, l) => both.every(r => r[s] <= r[l]) && both.some(r => both.some(o => r[s] > o[l]));      // sorted in every row, but not simply because the ranges differ
    return apart(0, 1) || apart(1, 0);
  },

  /** Groups of columns of a table whose values may move to other rows, each group as a whole. */
  blocks(t, links) {
    const group = t.names.map((_, i) => i), join = (a, b) => { const from = group[b], to = group[a]; group.forEach((g, i) => { if (g === from) group[i] = to; }); };
    for (const l of links) if (l.child === t) l.from.forEach(i => join(l.from[0], i));
    const some = t.rows.slice(0, 1000);
    if (t.names.length > 40) return [];
    for (let a = 0; a < group.length; a++) for (let b = a + 1; b < group.length; b++) if (group[a] !== group[b] && PracticeSet.related(some, a, b)) join(a, b);
    return [...new Set(group)].map(g => group.flatMap((x, i) => x === g ? [i] : [])).filter(g => !g.some(i => t.fixed.has(i)));
  },

  /**
   * Makes another database from this one, or returns null. Some rows go away, together with the rows that refer to them, and the values of a
   * column move to other rows. Nothing is invented and nothing is doubled, so that every rule still holds: the declared ones, which SQLite
   * checks, and the ones that only the teacher knows, for example that no two names are the same.
   * drop: take away 'rows' here and there, or all rows that share one 'value' (only this changes SELECT DISTINCT city), if possible in a column
   * named in `near`. move: let values move. counts: rows per table at the start, of which 60 % always stay.
   */
  derive(SQL, bytes, seed = 1, { drop = 'rows', move = true, near = new Set(), counts = {} } = {}) {
    const db = new Database(SQL, bytes), random = PracticeSet.random(seed * 7919), id = SqlText.ident;
    db.muted = true;
    try {
      db.db.run('PRAGMA foreign_keys = OFF');                  // rows go one after the other, the links are checked at the end
      if (PracticeSet.tablesOf(db).reduce((n, t) => n + Number(db.value(`SELECT count(*) FROM ${id(t)}`)), 0) > PracticeSet.LIMIT.rows) return null;
      const broken = () => db.query('PRAGMA foreign_key_check', [], PracticeSet.quiet).rows.length, before = broken();
      const { tables, links } = PracticeSet.read(db), gone = new Map(tables.map(t => [t, new Set()]));
      const key = (row, columns) => columns.some(i => row[i] === null || row[i] === undefined) ? null : Practice.key(columns.map(i => row[i]));
      for (const l of links) {
        l.children = new Map(); l.parents = new Map(l.parent.rows.map((r, i) => [key(r, l.to), i]));
        l.child.rows.forEach((r, i) => { const k = key(r, l.from); if (k !== null) { if (!l.children.has(k)) l.children.set(k, []); l.children.get(k).push(i); } });
        l.all = [...l.parents.keys()].every(k => l.children.has(k));       // every department has a member: keep it that way
      }
      /** Removes a row with everything that refers to it, unless that would be too much. */
      const take = (table, row) => {
        if (gone.get(table).has(row)) return false;
        const plan = [[table, row]];
        gone.get(table).add(row);
        for (const [t, i] of plan) for (const l of links) if (l.parent === t) for (const j of l.children.get(key(t.rows[i], l.to)) || []) if (!gone.get(l.child).has(j)) { gone.get(l.child).add(j); plan.push([l.child, j]); }
        const fine = [...new Set(plan.map(p => p[0]))].every(t => t.rows.length - gone.get(t).size >= Math.max(2, Math.ceil((counts[t.name] ?? t.rows.length) * .6)))
          && plan.every(([t, i]) => links.every(l => { if (!l.all || l.child !== t) return true; const k = key(t.rows[i], l.from), p = l.parents.get(k); return k === null || p === undefined || gone.get(l.parent).has(p) || l.children.get(k).some(j => !gone.get(t).has(j)); }));
        if (!fine) plan.forEach(([t, i]) => gone.get(t).delete(i));
        return fine;
      };
      if (drop === 'rows') for (const t of tables) {
        let want = Math.ceil(t.rows.length * (links.some(l => l.parent === t) ? .1 : .2)), tries = want * 6;
        for (const i of PracticeSet.shuffle(t.rows.keys(), random)) { if (!want || !tries--) break; if (take(t, i)) want--; }
      } else {
        const choices = tables.flatMap(t => t.names.flatMap((_, c) => { const values = [...new Set(t.rows.map(r => Practice.key([r[c]])))]; return values.length > 1 && values.length <= t.rows.length / 2 ? [[t, c, values]] : []; }));
        const best = choices.filter(([t, c]) => near.has(t.names[c])), list = best.length ? best : choices;
        if (!list.length) return null;
        const [t, c, values] = list[Math.floor(random() * list.length)], v = values[Math.floor(random() * values.length)];
        if (!t.rows.every((r, i) => Practice.key([r[c]]) !== v || gone.get(t).has(i) || take(t, i))) return null;
      }
      let changed = 0;
      db.change(() => {
        const each = (sql, list) => { const st = db.db.prepare(sql); try { list.forEach(p => st.run(p)); } finally { st.free(); } };
        for (const t of tables) if (gone.get(t).size) { each(`DELETE FROM ${id(t.name)} WHERE ${Database.whereKey(t.info)}`, [...gone.get(t)].map(i => t.keys[i])); changed++; }
        if (move) for (const t of tables) {
          const stay = [...t.rows.keys()].filter(i => !gone.get(t).has(i));
          for (const block of stay.length > 1 ? PracticeSet.blocks(t, links) : []) {
            const other = PracticeSet.shuffle(stay, random);
            db.db.run('SAVEPOINT block');
            try { each(`UPDATE ${id(t.name)} SET ${block.map(i => `${id(t.info.columns[i].name)} = ?`).join(', ')} WHERE ${Database.whereKey(t.info)}`, stay.map((i, n) => [...block.map(c => t.rows[other[n]][c]), ...t.keys[i]])); changed++; }
            catch { db.db.run('ROLLBACK TO block'); }          // a rule of the table forbids this move: its values stay where they are
            db.db.run('RELEASE block');
          }
        }
      });
      if (!changed || broken() > before || db.value('PRAGMA integrity_check(1)') !== 'ok') return null;
      db.commit();
      db.db.run('VACUUM');
      return db.db.export();
    } catch { return null; } finally { db.close(); }
  },

  /** What a solution shows, or which rows it touches. The database stays as it was. */
  outcome(db, e) {
    const statement = SqlText.splitStatements(e.solution)[0];
    if (!e.change) { try { return { rows: db.execute(statement).rows }; } finally { db.revert(); } }
    const read = () => PracticeSet.known.get(db).map(({ name }) => {
      const { key } = db.describe(name), k = key.length;
      return { name, rows: new Map(db.query(`SELECT ${[...key, '*'].join(', ')} FROM ${SqlText.ident(name)}`, [], PracticeSet.quiet).rows.map((r, i) => [k ? Practice.key(r.slice(0, k)) : i + Practice.key(r), Practice.key(r.slice(k))])) };
    });
    const before = read();
    try {
      db.execute(statement);
      return { tables: read().map(({ name, rows }, i) => { const old = before[i].rows; return { name, old, touched: [...old.keys()].filter(k => rows.get(k) !== old.get(k)), removed: [...old.keys()].filter(k => !rows.has(k)).length, added: [...rows].filter(([k]) => !old.has(k)).map(r => r[1]) }; }) };
    } finally { db.revert(); }
  },

  /** Would an answer with typed-in values, taken from the first database, fail on the second one? a and b are the two outcomes. */
  tells(e, a, b) {
    const words = SqlText.tokenize(e.solution).filter(t => t.kind === 'keyword').map(t => t.text.toUpperCase());
    if (e.change ? /^(INSERT|REPLACE)$/.test(words[0]) && !words.includes('SELECT') : !words.includes('FROM')) return true;       // there the typed-in values are the right answer
    if (!e.change) return !!Practice.difference(a.rows, b.rows, e.ordered);
    return a.tables.some(t => {
      const u = b.tables.find(x => x.name === t.name);
      if (t.added.length && JSON.stringify([...t.added].sort()) !== JSON.stringify([...u.added].sort())) return true;
      return t.touched.length && (t.touched.length === t.old.size || t.touched.filter(k => u.old.has(k)).sort().join() !== [...u.touched].sort().join());
    });
  },

  /**
   * Looks for the derived database that tells typed-in answers from real ones in as many exercises as possible. Resolves to its bytes or null.
   * pause() is called between the attempts, so that the page can be drawn.
   */
  async second(SQL, bytes, exercises, pause = async () => {}) {
    const first = PracticeSet.open(SQL, bytes), end = Date.now() + 5000;
    try {
      const counts = Object.fromEntries(PracticeSet.tablesOf(first).map(t => [t, Number(first.value(`SELECT count(*) FROM ${SqlText.ident(t)}`))]));
      const mine = exercises.flatMap(e => { try { return [[e, PracticeSet.outcome(first, e)]]; } catch { return []; } });
      let best = null, most = -1, near = new Set();
      for (let n = 1; n <= 45 && Date.now() < end; n++) {
        await pause();
        const add = best && n % 3 === 0, next = PracticeSet.derive(SQL, add ? best : bytes, n, { drop: n % 3 === 1 ? 'rows' : 'value', move: !add, near, counts });
        if (!next) continue;
        let good = 0, db;
        const left = [];                                       // the exercises that this one does not help
        try { db = PracticeSet.open(SQL, next); for (const [e, a] of mine) if (PracticeSet.tells(e, a, PracticeSet.outcome(db, e))) good++; else left.push(e); }
        catch { good = -1; } finally { db?.close(); }           // a solution fails there: not usable
        if (good > most) { best = next; most = good; near = new Set(left.flatMap(e => SqlText.tokenize(e.solution).filter(t => t.kind === 'word' || t.kind === 'name').map(t => t.text.replace(/^["`[]|["`\]]$/g, '').toLowerCase()))); }
        if (most === mine.length) break;
      }
      return best;
    } finally { first.close(); }
  },

  // ---------------------------------------------------------------- advice for the teacher

  /** Is the result left to chance? Then a right answer could be refused. Ties are broken at random here to find out. */
  shaky(db, e, rows) {
    const { sql } = SqlText.splitStatements(e.solution)[0], words = PracticeSet.outside(sql), order = words.findLastIndex(t => t.word === 'ORDER');
    const other = text => { try { return !!Practice.difference(db.query(text, [], PracticeSet.quiet).rows, rows, e.ordered); } catch { return false; } };
    if (order < 0) { db.db.run('PRAGMA reverse_unordered_selects = ON'); try { return other(sql); } finally { db.db.run('PRAGMA reverse_unordered_selects = OFF'); } }
    const at = words.slice(order).find(t => t.word === 'LIMIT')?.start ?? sql.length, text = `${sql.slice(0, at)}, random() ${sql.slice(at)}`;
    return [1, 2, 3, 4].some(() => other(text));
  },

  /** Checks one exercise. Resolves to {error, warnings, tells}; tells is null without a second database. */
  async examine(databases, e, run) {
    const out = { error: '', warnings: [], tells: null };
    try {
      const r = await Practice.check(databases, PracticeSet.ready(e, databases[0]), e.solution, run);
      if (!r.ok) { out.error = T('The solution gives another result each time it runs, so no answer can be compared with it.'); return out; }
      const results = databases.map(db => PracticeSet.outcome(db, e));
      if (!e.change) {
        if (!results[0].rows.length) out.warnings.push(T('The solution shows no rows.'));
        if (/'now'|CURRENT_(DATE|TIME)/i.test(e.solution)) out.warnings.push(T('The result depends on the day or time, so it changes later.'));
        if (databases.some((db, i) => PracticeSet.shaky(db, e, results[i].rows))) out.warnings.push(e.ordered ? T('Some rows are equal in the sorting, so their order is open and a right answer could be refused. Sort by one more column.') : T('Which rows are shown is left to chance, so a right answer could be refused. Rows are equal where LIMIT cuts, or the sorting is missing.'));
      } else if (results[0].tables.every(t => !t.touched.length && !t.added.length)) out.warnings.push(T('The solution changes nothing.'));
      if (results[1]) { out.tells = !!PracticeSet.tells(e, ...results); if (!out.tells) out.warnings.push(T('The second database gives the same result, so an answer with typed-in values would be accepted.')); }
    } catch (x) { out.error = x.stopped ? T('The solution takes too long.') : x.message; }
    return out;
  },

  // ---------------------------------------------------------------- the set file

  text(v, name, max, required = true) {
    if (v === undefined || v === null) v = '';
    if (typeof v !== 'string') throw new Error(T`${name} is not text.`);
    if (required && !v.trim()) throw new Error(T`${name} is missing.`);
    if (v.length > max) throw new Error(T`${name} is longer than ${max} characters.`);
    return v.trim();
  },
  parseJson(bytes, max, what) {
    if (bytes.length > max) throw new Error(T`The file is larger than ${max / 1e6} MB.`);
    let p;
    try { p = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* reported below */ }
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error(T`This is not ${what}.`);
    return p;
  },
  version(v, what) { if (v !== 1) throw new Error(v > 1 ? T('This file was made by a newer version of LiteBench.') : T`This is not ${what}.`); },

  /** Takes over the known fields of an exercise and nothing else. Used for the form and for files. */
  exercise(x, n) {
    const { text, LIMIT: L } = PracticeSet, where = T`Exercise ${n}: `;
    if (!x || typeof x !== 'object') throw new Error(where + T('is empty.'));
    const e = { id: x.id, title: text(x.title, where + 'the title', L.title), level: text(x.level, where + 'the level', L.title, false) || T('Exercises'), task: text(x.task, where + 'the task', L.text), hint: text(x.hint, where + 'the hint', L.text, false), solution: text(x.solution, where + 'the solution', L.sql), ordered: x.ordered === true, ids: x.ids === true };
    if (!/^e-[a-z0-9]{4,30}$/.test(e.id)) throw new Error(where + T('the id is not valid.'));
    try { e.change = PracticeSet.changes(e.solution); } catch (error) { throw new Error(where + error.message); }
    if (!e.change) {
      if (!Array.isArray(x.columns) || !x.columns.length || x.columns.length > L.columns) throw new Error(where + T('the list of columns is missing.'));
      e.columns = x.columns.map(c => text(c, where + 'the name of a column', L.title));
    }
    return e;
  },

  /** set = {id, title, name, solutions, derived, exercises, databases: [bytes, bytes?]} */
  pack(set) {
    if (!set.exercises.length) throw new Error(T('Add an exercise first.'));
    const exercises = set.exercises.map((x, i) => { const { solution, ...e } = PracticeSet.exercise(x, i + 1); return { ...e, solution: PracticeSet.veil(solution) }; });
    return JSON.stringify({ litebenchSet: 1, id: set.id, title: PracticeSet.text(set.title, T('The title of the set'), PracticeSet.LIMIT.title), name: set.name, solutions: !!set.solutions, derived: !!set.derived, exercises, databases: set.databases.map(PracticeSet.toBase64) });
  },

  /** Reads a set file. The file may come from anywhere, so everything in it is checked. */
  parse(SQL, bytes) {
    const L = PracticeSet.LIMIT, p = PracticeSet.parseJson(bytes, L.file, 'an exercise set');
    PracticeSet.version(p.litebenchSet, 'an exercise set');
    if (typeof p.id !== 'string' || !/^s-[a-z0-9]{4,30}$/.test(p.id)) throw new Error(T('The id of the set is not valid.'));
    if (!Array.isArray(p.exercises) || !p.exercises.length) throw new Error(T('The set has no exercises.'));
    if (p.exercises.length > L.exercises) throw new Error(T`The set has more than ${L.exercises} exercises.`);
    if (!Array.isArray(p.databases) || !p.databases.length || p.databases.length > 2 || p.databases.some(d => typeof d !== 'string')) throw new Error(T('The database of the set is missing.'));
    if (p.databases.some(d => d.length > L.database * 4 / 3 + 4)) throw new Error(T`A database in the set is larger than ${L.database / 1e6} MB.`);
    const exercises = p.exercises.map((x, i) => {
      let solution;
      try { solution = PracticeSet.unveil(x.solution); } catch { throw new Error(T`Exercise ${i + 1}: the solution cannot be read.`); }
      return PracticeSet.exercise({ ...x, solution }, i + 1);
    });
    if (new Set(exercises.map(e => e.id)).size !== exercises.length) throw new Error(T('Two exercises have the same id.'));
    const set = { id: p.id, title: PracticeSet.text(p.title, T('The title of the set'), L.title), name: PracticeSet.text(p.name, T('The name of the database'), 200, false) || 'set.db', solutions: p.solutions === true, derived: p.derived === true, exercises };
    try { set.databases = p.databases.map(PracticeSet.fromBase64); } catch { throw new Error(T('The database in it is damaged.')); }
    const open = [];
    try { for (const d of set.databases) open.push(PracticeSet.open(SQL, d)); if (open[1]) PracticeSet.sameTables(...open); } finally { open.forEach(db => db.close()); }
    return set;
  },

  // ---------------------------------------------------------------- progress and results

  progress: saved => ({ solved: [], answers: {}, current: '', tries: {}, first: {}, accepted: {}, shown: {}, ...saved }),

  /** Counts an attempt. After the first right answer nothing is counted any more. */
  note(p, id, text, ok, now = new Date()) {
    if (!text.trim() || p.first[id]) return;
    p.tries[id] = (p.tries[id] || 0) + 1;
    if (ok) { p.first[id] = now.toISOString(); p.accepted[id] = text.trim().slice(0, PracticeSet.LIMIT.sql); }
  },

  /** The content of a result file. student = {id, name}. */
  result(set, p, student, now = new Date()) {
    return { litebenchResult: 1, set: { id: set.id, title: set.title }, student: { id: student.id, name: student.name }, saved: now.toISOString(),
      exercises: set.exercises.map(e => ({ id: e.id, title: e.title, solved: !!p.first[e.id], tries: p.tries[e.id] || 0, first: p.first[e.id] || null, answer: p.accepted[e.id] || '', solutionShown: !!p.shown[e.id] })) };
  },
  summary(r) {
    const time = t => t.slice(0, 16).replace('T', ' ') + ' UTC';
    return [`${r.set.title}: ${r.student.name}`, T`${r.exercises.filter(e => e.solved).length} of ${r.exercises.length} solved, ${time(r.saved)}`, '', ...r.exercises.flatMap((e, i) => [`${i + 1}. ${e.title}: ${PracticeSet.cell(e)}${e.first ? `, ${time(e.first)}` : ''}${e.solutionShown ? T(', solution shown') : ''}`, ...(e.answer ? [e.answer.replace(/^/gm, '   ')] : [])])].join('\n') + '\n';
  },
  cell: e => !e || (!e.tries && !e.solved) ? T('not tried') : `${e.solved ? T('solved') : T('not solved')}, ${e.tries} ${e.tries === 1 ? T('attempt') : T('attempts')}`,

  parseResult(bytes) {
    const { text, LIMIT: L } = PracticeSet, p = PracticeSet.parseJson(bytes, L.result, 'a result file');
    PracticeSet.version(p.litebenchResult, 'a result file');
    const date = v => { if (typeof v !== 'string' || v.length > 40 || isNaN(Date.parse(v))) throw new Error(T('A time in the file is not valid.')); return new Date(v).toISOString(); };
    if (!Array.isArray(p.exercises) || !p.exercises.length || p.exercises.length > L.exercises) throw new Error(T('The list of exercises is missing.'));
    return { set: { id: text(p.set?.id, T('The id of the set'), 40), title: text(p.set?.title, T('The title of the set'), L.title) }, student: { id: text(p.student?.id, T('The id of the student'), 40, false), name: text(p.student?.name, T('The name of the student'), L.title) }, saved: date(p.saved),
      exercises: p.exercises.map(e => {
        if (!e || !Number.isInteger(e.tries) || e.tries < 0 || e.tries > 1e6) throw new Error(T('A number of attempts is not valid.'));
        return { id: text(e.id, T('The id of an exercise'), 40), title: text(e.title, T('The title of an exercise'), L.title), solved: e.solved === true, tries: e.tries, first: e.first ? date(e.first) : null, answer: text(e.answer, T('An answer'), L.sql, false), solutionShown: e.solutionShown === true };
      }) };
  },

  /** Adds a result to a list. The same student counts once per set, with the newest file. */
  addResult(list, r) {
    const same = x => x.set.id === r.set.id && x.student.id === r.student.id && x.student.name === r.student.name, old = list.find(same);
    if (old && old.saved > r.saved) return list;
    return [...list.filter(x => !same(x)), r].sort((a, b) => a.student.name.localeCompare(b.student.name));
  },
  /** One set as a table: all exercises that occur, and one line per student. */
  table(list) {
    const exercises = new Map(list.flatMap(r => r.exercises.map(e => [e.id, e.title])));
    return { exercises: [...exercises].map(([id, title]) => ({ id, title })), students: list.map(r => ({ result: r, solved: r.exercises.filter(e => e.solved).length, cells: [...exercises.keys()].map(id => r.exercises.find(e => e.id === id)) })) };
  },
  csv(list) {
    const { exercises, students } = PracticeSet.table(list), safe = v => typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v;      // a spreadsheet would run a cell that starts with =
    return Csv.stringify(['student', 'file saved', 'solved', ...exercises.flatMap((e, i) => ['', ' attempts', ' first right answer', ' answer', ' solution shown'].map(x => `${i + 1}. ${e.title}${x}`))],
      students.map(s => [s.result.student.name, s.result.saved, s.solved, ...s.cells.flatMap(e => e ? [e.solved ? 'yes' : 'no', e.tries, e.first, e.answer || null, e.solutionShown ? 'yes' : 'no'] : [null, null, null, null, null])].map(safe)));
  }
};

/** The screen. Tools.practice() asks it which set is shown and lets it draw the other two pages, "make" and "results". */
const PracticeDesk = {
  sets: [], active: null, page: null, draft: null, reports: [], working: 0,

  // ---------------------------------------------------------------- storage: sets in IndexedDB, progress in localStorage

  store(mode, action) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('litebench-practice-sets', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('sets', { keyPath: 'id' });
      open.onerror = () => reject(open.error);
      open.onsuccess = () => { const r = action(open.result.transaction('sets', mode).objectStore('sets')); r.onsuccess = () => { resolve(r.result); open.result.close(); }; r.onerror = () => { reject(r.error); open.result.close(); }; };
    });
  },
  /** Stores a set or the draft. Without storage it lasts until the page is closed. */
  put({ open, progress, checks, ...set }) { return this.store('readwrite', s => s.put(set)).then(() => true, () => false); },
  remember(key, value) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* works for this visit only */ } },
  recall(key) { try { return localStorage.getItem(key); } catch { return null; } },

  /** Brings back the sets of earlier visits. */
  async start() {
    let all = [];
    try { all = await this.store('readonly', s => s.getAll()); } catch { return; }
    this.draft ||= all.find(s => s.id === 'draft') || null;
    this.sets = [...all.filter(s => s.id !== 'draft' && !this.sets.some(x => x.id === s.id)), ...this.sets];
    this.active ||= this.sets.find(s => s.id === this.recall('litebench-practice-active')) || null;
    if (this.sets.length && App.tab === Tools && Tools.current === 'practice') this.show(this.page);
  },

  learned(set) {
    if (set.progress) return set.progress;
    let saved = null;
    if (!set.trial) try { saved = JSON.parse(this.recall('litebench-practice-' + set.id)); } catch { /* damaged, start again */ }
    return set.progress = PracticeSet.progress(saved);
  },
  keep(set) { if (!set.trial) this.remember('litebench-practice-' + set.id, JSON.stringify(this.learned(set))); },
  forget(set) { set.progress = PracticeSet.progress(); this.keep(set); },
  note(set, exercise, text, ok) { PracticeSet.note(this.learned(set), exercise.id, text, ok); this.keep(set); },

  /** The databases of a set, opened when they are needed for the first time. */
  databases(set) { return set.open ||= set.databases.map(d => PracticeSet.open(App.SQL, d, set.name)); },
  exercises(set) {
    try { const [db] = this.databases(set); return set.exercises.map(e => PracticeSet.ready(e, db)); }
    catch (e) { this.active = null; throw e; }                  // the next click shows the built-in set again
  },
  /** A teacher wants to know whether an answer was written before or after looking. */
  sawSolution(set, exercise) { const p = this.learned(set); if (!p.first[exercise.id]) { p.shown[exercise.id] = true; this.keep(set); } },
  /** Closes the databases of a set as soon as no answer is being checked on them. */
  release(set) { const { open } = set || {}; if (!open) return; set.open = null; const close = () => { if (Tools.checking) setTimeout(close, 300); else open.forEach(db => db.close()); }; close(); },

  // ---------------------------------------------------------------- moving between sets and pages

  show(page = null) { if (Tools.checking && Runner.busy) Runner.stop(); this.page = page; Tools.current = 'practice'; if (App.tab === Tools) Tools.open('practice'); else App.show(Tools); },
  choose(set) {
    if (this.active?.trial && this.active !== set) this.release(this.active);
    this.active = set;
    if (!set?.trial) this.remember('litebench-practice-active', set ? set.id : null);
    this.show();
  },

  /** Set files and result files, from the menu, a button or dropped onto the page. The open database is not touched. */
  async load(f) {
    try {
      if (/\.lbresult$/i.test(f.name)) { this.reports = PracticeSet.addResult(this.reports, PracticeSet.parseResult(f.bytes)); this.group = this.reports.at(-1).set.id; this.show('results'); return; }
      const set = PracticeSet.parse(App.SQL, f.bytes), old = this.sets.find(s => s.id === set.id);
      if (old) { set.progress = this.learned(old); this.release(old); this.sets[this.sets.indexOf(old)] = set; } else this.sets.push(set);
      const kept = await this.put(set);
      this.choose(set);
      toast(T`${set.title} was ${old ? T('loaded again, your progress is kept') : T('added')}.${kept ? '' : T(' This browser cannot store it, so load it again next time.')}`);
    } catch (e) { toast(`${f.name}: ${e.message}`, true); }
  },
  async pick() { const f = await Files.pick('.lbset'); if (f) await this.load(f); },
  async pickResults() { for (const f of await Files.pick('.lbresult', true)) await this.load(f); },
  async remove(set) {
    if (!await confirmDialog(T`Remove ${set.title}?`, T('The set, your answers and your progress in it are deleted from this browser. The file stays where it is.'), T('Remove'))) return;
    this.sets = this.sets.filter(s => s !== set);
    this.store('readwrite', s => s.delete(set.id)).catch(() => {});
    this.choose(null); this.release(set); this.remember('litebench-practice-' + set.id, null);
  },

  /** The row above the exercises. */
  bar() {
    const set = this.active;
    if (set?.trial) return el('div', { class: 'row notice' }, T('You are trying the set as a student. Nothing is saved.'), button(T('Back to editing'), () => { this.release(set); this.active = null; this.show('make'); }));
    return el('div', { class: 'row' }, el('label', { class: 'inline' }, T('Set '), select([['', T('Built-in library exercises')], ...this.sets.map(s => [s.id, s.title])], set?.id || '', id => { this.choose(this.sets.find(s => s.id === id) || null); $('#practiceSet').focus(); }, { id: 'practiceSet' })),
      button(T('Load a set file'), () => this.pick()), button(T('Make a set'), () => this.make1()), button(T('Class results'), () => this.show('results')), set ? button(T('Remove this set'), () => this.remove(set), { class: 'plain' }) : null);
  },

  /** Name, result file and summary, below the exercises of a set. */
  handIn(set) {
    if (set.trial) return null;
    let student = null;
    try { student = JSON.parse(this.recall('litebench-student')); } catch { /* not entered yet */ }
    student = { id: typeof student?.id === 'string' ? student.id : PracticeSet.newId('p'), name: typeof student?.name === 'string' ? student.name : '' };
    const name = el('input', { type: 'text', id: 'studentName', maxLength: 80, value: student.name, autocomplete: 'name', oninput: () => { student.name = name.value.trim(); this.remember('litebench-student', JSON.stringify(student)); } });
    const send = action => () => { if (!student.name) { toast(T('Enter your name first.'), true); name.focus(); return; } action(PracticeSet.result(set, this.learned(set), student)); };
    return el('div', { class: 'hand-in' }, el('h3', {}, T('For your teacher')), el('p', { class: 'hint' }, T('The result lists each exercise with your attempts, the time of the first right answer and that answer.')),
      el('div', { class: 'row' }, el('label', { class: 'inline' }, T('Your name '), name), button(T('Save result file'), send(r => Files.saveSafely(`${this.fileName(`${set.title} ${student.name}`)}.lbresult`, JSON.stringify(r, null, 1)))), button(T('Copy summary'), send(r => copyText(PracticeSet.summary(r))))));
  },
  fileName: text => text.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) || 'practice',

  /** Tables of the set with their first rows: the open database is another one, so this is where students see the data. */
  data(set) {
    const [db] = this.databases(set);
    return el('details', {}, el('summary', {}, T('Tables and rows')), el('div', { class: 'stack set-data' }, PracticeSet.tablesOf(db).map(t => {
      const box = el('div', { class: 'scroll' }), n = Number(db.value(`SELECT count(*) FROM ${SqlText.ident(t)}`));
      return el('details', { ontoggle: e => { if (e.target.open && !box.firstChild) attempt(() => { const r = db.query(`SELECT * FROM ${SqlText.ident(t)} LIMIT 10`, [], { log: false }); box.append(plainTable(r.columns, r.rows)); }); } },
        el('summary', {}, el('strong', {}, t), `: ${db.describe(t).columns.map(c => c.name).join(', ')}`), el('p', { class: 'hint' }, n > 10 ? T`The first 10 of ${n} rows.` : `${n} ${n === 1 ? T('row') : T('rows')}.`), box);
    }), el('div', { class: 'row' }, button(T('Open a copy of this database'), () => App.replace(() => new Database(App.SQL, set.databases[0], set.name)), { title: T('Takes the place of the database you have open') }))));
  },

  /** Runs a SELECT in the second thread, if possible, so that it can be stopped. */
  async run(s, db, who = '') {
    if (Runner.canRun(s, db)) {
      while (Runner.busy) await new Promise(r => setTimeout(r, 30));      // the second thread takes one query at a time
      PracticeDesk.runs = who;
      const late = setTimeout(() => Runner.stop(), 5000);
      try { return await Runner.run(s.sql, db, 50000); } catch (e) { if (!e.noWorker) throw e; } finally { clearTimeout(late); }
    }
    return db.execute(s);
  },

  // ---------------------------------------------------------------- making a set

  /** A copy of the open database for the draft. */
  snapshot() {
    if (App.password) throw new Error(T('An encrypted database is not put into a set, because everybody could read it there.'));
    const bytes = PracticeSet.clean(App.SQL, App.db.toBytes());
    if (bytes.length > PracticeSet.LIMIT.database) throw new Error(T`The database is larger than ${PracticeSet.LIMIT.database / 1e6} MB.`);
    return bytes;
  },
  make1() {
    attempt(() => {
      this.draft ||= { id: 'draft', set: PracticeSet.newId('s'), title: '', name: App.db.name, bytes: this.snapshot(), second: null, mode: 'auto', secondName: '', solutions: false, exercises: [] };
      this.show('make');
    });
  },
  /** Changes the draft and checks it again. */
  update(changes) { Object.assign(this.draft, changes); this.put(this.draft); this.refresh(); },

  /** Runs all solutions on both databases, after making the second one if it is missing or could be better. */
  async refresh() {
    const d = this.draft, turn = ++this.working, old = () => turn !== this.working || d !== this.draft;
    this.checks = null; this.draw?.();
    let open = [];
    try {
      const examine = async () => { const list = []; for (const e of d.exercises) { list.push(await PracticeSet.examine(open, e, this.run)); if (old()) return null; } return list; };
      const reopen = () => { open.forEach(db => db.close()); open = []; for (const b of [d.bytes, d.second]) if (b) open.push(PracticeSet.open(App.SQL, b)); };
      reopen();
      let checks = await examine();
      if (checks && d.mode === 'auto' && d.exercises.length && (!d.second || checks.some(c => c.error || !c.tells))) {
        const second = await PracticeSet.second(App.SQL, d.bytes, d.exercises, () => new Promise(r => setTimeout(r)));
        if (old()) return;
        d.second = second; this.put(d); reopen(); checks = await examine();
      }
      if (old()) return;
      this.checks = checks; this.draw?.();
    } catch (e) { if (!old()) toast(e.message, true); } finally { open.forEach(db => db.close()); }
  },

  /** The page on which a teacher writes a set. */
  make() {
    const d = this.draft, list = el('ol', { class: 'set-list' }), about = el('p', { role: 'status' });
    const title = el('input', { type: 'text', id: 'setTitle', maxLength: PracticeSet.LIMIT.title, value: d.title, oninput: () => { d.title = title.value; this.put(d); } });
    const move = (i, by) => { const a = [...d.exercises]; [a[i], a[i + by]] = [a[i + by], a[i]]; if (this.checks) { const c = this.checks; [c[i], c[i + by]] = [c[i + by], c[i]]; } d.exercises = a; this.put(d); if (this.checks) this.draw(); else this.refresh(); [...list.children[i + by].querySelectorAll('button')].find(b => b.textContent === (by < 0 ? T('Up') : T('Down')) && !b.disabled)?.focus(); };
    this.draw = () => {
      const c = this.checks;
      list.replaceChildren(...d.exercises.map((e, i) => { const r = c?.[i], name = `${e.title}`; return el('li', {}, el('div', {}, el('strong', {}, `${i + 1}. ${name}`), el('small', {}, ` ${e.level}${e.change ? T(', changes data') : ''}${e.ordered ? T(', in this order') : ''}`)),
        r?.error ? el('p', { class: 'dialog-error' }, r.error) : null, r?.warnings.map(w => el('p', { class: 'notice' }, w)), r && !r.error && !r.warnings.length ? el('p', { class: 'good' }, r.tells ? T('Works on both databases, and typed-in answers fail.') : T('Works.')) : null,
        el('div', { class: 'row' }, button(T('Edit'), () => this.edit(e), { 'aria-label': T`Edit ${name}` }), button(T('Up'), () => move(i, -1), { disabled: !i, 'aria-label': T`Move ${name} up` }), button(T('Down'), () => move(i, 1), { disabled: i === d.exercises.length - 1, 'aria-label': T`Move ${name} down` }),
          button(T('Delete'), async () => { if (await confirmDialog(T`Delete ${name}?`, T('The exercise is removed from the set.'), T('Delete'))) this.update({ exercises: d.exercises.filter(x => x !== e) }); }, { 'aria-label': T`Delete ${name}` }))); }));
      about.textContent = !d.exercises.length ? (d.mode === 'auto' ? T('The second database is made after the first exercise.') : '') : !c ? T('Checking the exercises …') : d.mode === 'none' ? T('The set has one database, so an answer with typed-in values is accepted.')
        : !d.second ? T('No second database could be made from these rows. The set works with one, but an answer with typed-in values is accepted.') : T`The second database is ready. It catches typed-in answers in ${c.filter(x => x.tells).length} of ${c.length} exercises.`;
    };
    const mode = select([['auto', T('Make it from this database')], ['file', d.mode === 'file' ? T`My own file: ${d.secondName}` : T('My own file …')], ['none', T('Do without')]], d.mode, async v => {
      if (v !== 'file') { this.update({ mode: v, second: null }); return; }
      const f = await Files.pick(Files.DB);
      mode.value = d.mode;
      if (f) try {
        const other = await App.make(f);
        if (!other) return;
        const second = PracticeSet.clean(App.SQL, other.toBytes()), dbs = [];
        other.close();
        try { for (const b of [d.bytes, second]) dbs.push(PracticeSet.open(App.SQL, b)); PracticeSet.sameTables(...dbs); } finally { dbs.forEach(db => db.close()); }
        Object.assign(d, { mode: 'file', second, secondName: f.name }); this.show('make');
      } catch (e) { toast(e.message, true); }
    }, { id: 'secondMode' });
    const shown = check(T('Students may look at the solutions'), d.solutions, { onchange: e => { d.solutions = e.target.checked; this.put(d); } });
    const ready = () => {
      if (!d.exercises.length) throw new Error(T('Add an exercise first.'));
      if (!this.checks) throw new Error(T('The exercises are still being checked. Try again in a moment.'));
      const bad = this.checks.findIndex(c => c.error);
      if (bad >= 0) throw new Error(T`Exercise ${bad + 1} does not work yet.`);
      return { id: d.set, title: d.title, name: d.name, solutions: d.solutions, derived: d.mode === 'auto', exercises: d.exercises, databases: [d.bytes, d.second].filter(Boolean) };
    };
    this.refresh();
    return [el('div', { class: 'row' }, button(T('Back to the exercises'), () => this.show()), button(T('New set'), async () => { if (await confirmDialog(T('Start a new set?'), T('The exercises on this page are deleted. A saved set file stays.'), T('Start new'))) { this.draft = null; this.make1(); if (!this.draft) this.show(); } }), button(T('Edit a set file'), () => this.editFile())),
      el('p', {}, T('Write your own exercises. Students get one file with the exercises and a copy of the database, and every query with the right result is accepted.')),
      field(T('Title of the set'), title),
      el('div', { class: 'row' }, el('span', {}, T('Database: '), el('strong', {}, d.name), T`, copied into the set.`), button(T('Copy the open database again'), () => attempt(() => { Object.assign(d, { bytes: this.snapshot(), name: App.db.name, second: d.mode === 'file' ? d.second : null }); toast(T`The set now uses ${d.name}.`); this.show('make'); }))),
      el('h3', {}, T('Exercises')), list, el('div', { class: 'row' }, button(T('Add exercise'), () => this.edit(null), { class: 'primary' }), button(T('Try as a student'), () => attempt(() => this.choose({ ...ready(), id: 'trial', title: d.title || T('Your set'), trial: true })))),
      el('h3', {}, T('Second database')), el('label', { class: 'inline' }, T('Other rows '), mode), about,
      el('p', { class: 'hint' }, T('Answers are also tried on a second database with other rows. This catches values that were typed in from the screen. Made automatically, it leaves out some rows and moves values between rows, and the keys and rules of the tables still hold. Use your own file, with the same tables, if your data follow a rule that the tables do not state, such as a total that repeats a sum. There you can also add rows that only just fit a condition, or only just do not.')),
      el('h3', {}, T('File')), shown.node,
      el('p', { class: 'notice' }, T('The file contains the solutions, because answers are checked without a server. They are not visible at a glance, but a determined student can read them. It also contains the whole database, so leave out rows that students must not see.')),
      el('div', { class: 'row' }, button(T('Save set file'), () => attempt(() => { const set = ready(); Files.saveSafely(`${this.fileName(set.title)}.lbset`, PracticeSet.pack(set)); }), { class: 'primary' }))];
  },

  async editFile() {
    const f = await Files.pick('.lbset');
    if (!f || (this.draft.exercises.length && !await confirmDialog(T('Replace the exercises on this page?'), T('The set in the file takes their place.'), T('Replace')))) return;
    attempt(() => {
      const s = PracticeSet.parse(App.SQL, f.bytes), [bytes, second = null] = s.databases;
      this.draft = { id: 'draft', set: s.id, title: s.title, name: s.name, bytes, second, mode: !second ? 'none' : s.derived ? 'auto' : 'file', secondName: 'from the set file', solutions: s.solutions, exercises: s.exercises };
      this.put(this.draft); this.show('make');
    });
  },

  /** The form for one exercise. The solution runs while it is typed, and its result is shown. */
  async edit(e) {
    const d = this.draft, x = e || { title: '', level: d.exercises.at(-1)?.level || '', task: '', solution: '', hint: '' }, db = PracticeSet.open(App.SQL, d.bytes);
    const input = (id, value) => el('input', { type: 'text', id, maxLength: PracticeSet.LIMIT.title, value }), area = (id, value, rows, props = {}) => el('textarea', { id, rows, value, maxLength: PracticeSet.LIMIT.text, ...props });
    const title = input('exTitle', x.title), level = input('exLevel', x.level), task = area('exTask', x.task, 2), hint = area('exHint', x.hint, 2);
    const solution = area('exSolution', x.solution, 5, { class: 'mono', spellcheck: false, autocapitalize: 'off', maxLength: PracticeSet.LIMIT.sql, oninput: () => { clearTimeout(timer); timer = setTimeout(preview, 400); } });
    const ordered = check(T('Rows must be in this order'), !!x.ordered, { id: 'exOrdered' }), ids = check(T('The number (id) of a new row must be the same too'), !!x.ids, { id: 'exIds' });
    const names = el('div', { class: 'fields' }), result = el('div', { class: 'stack', role: 'status' });
    let timer = 0, turn = 0, running = null, shown = [], labels = [...x.columns || []], change = false;
    const columnNames = () => [...names.querySelectorAll('input')].map(i => i.value.trim());
    const look = async mine => {
      const sql = solution.value.trim();
      if (!sql) { result.replaceChildren(el('p', { class: 'hint' }, T('The result of the solution appears here.'))); names.replaceChildren(); shown = []; return; }
      try {
        change = PracticeSet.changes(sql);
        const r = change ? PracticeSet.outcome(db, { solution: sql, change }) : await this.run(SqlText.splitStatements(sql)[0], db, 'preview');
        if (mine !== turn) return;
        ordered.node.hidden = change; ids.node.hidden = !change;
        if (change) {
          const rows = r.tables.filter(t => t.touched.length || t.added.length).map(t => [t.name, String(t.touched.length - t.removed), String(t.added.length), String(t.removed)]);
          names.replaceChildren(); shown = [];
          result.replaceChildren(el('h3', {}, T('What the solution changes')), rows.length ? plainTable([T('Table'), T('Changed'), T('Added'), T('Removed')], rows) : el('p', {}, T('Nothing.')), el('p', { class: 'hint' }, T('Afterwards all rows of all tables are compared, in any order. The number that SQLite gives to a new row may differ.')));
          return;
        }
        if (r.columns.join('\n') !== shown.join('\n')) {             // keep the names that were typed for columns that are still there
          const typed = columnNames(), before = shown;
          names.replaceChildren(...r.columns.map((c, i) => { const at = before.indexOf(c); return field(T`Column ${i + 1}`, input(`exColumn${i}`, (at >= 0 ? typed[at] : !before.length ? labels[i] : '') || c.slice(0, PracticeSet.LIMIT.title))); }));
          shown = r.columns;
        }
        result.replaceChildren(...[el('h3', {}, T`Expected result, ${r.rows.length} ${r.rows.length === 1 ? T('row') : T('rows')}`), el('div', { class: 'scroll' }, plainTable(r.columns, r.rows.slice(0, 10))), r.rows.length > 10 ? el('p', { class: 'hint' }, T`${r.rows.length - 10} more rows.`) : null].filter(Boolean));
      } catch (error) {
        if (mine !== turn) return;
        result.replaceChildren(el('p', { class: 'dialog-error' }, error.stopped ? T('The solution takes too long.') : [error.message.replace(/^t/, 'T'), Analysis.explain(db, error.message)].filter(Boolean).join('. ').replace('..', '.')));
      }
    };
    const halt = () => { if (running && Runner.busy && this.runs === 'preview') Runner.stop(); };
    const preview = async () => { clearTimeout(timer); const mine = ++turn; halt(); await running; if (mine === turn) { running = look(mine); await running; running = null; } };
    preview();
    const levels = [...new Set(d.exercises.map(o => o.level))];
    level.setAttribute('list', 'exLevels');
    const body = [el('div', { class: 'fields' }, field(T('Title'), title), field(T('Level'), level, T('Exercises with the same level stand together.'))), el('datalist', { id: 'exLevels' }, levels.map(l => el('option', { value: l }))),
      field(T('Task'), task), field(T('Solution'), solution, T('One SELECT, INSERT, UPDATE or DELETE that is right.')), result, ordered.node, ids.node, el('div', { class: 'stack' }, names), field(T('Hint (optional)'), hint)];
    const done = await dialog(e ? T`Edit ${e.title}` : T('New exercise'), body, { ok: T('Save exercise'), wide: true, onOk: async () => {
      await preview();
      const next = PracticeSet.exercise({ id: e && e.solution === solution.value.trim() ? e.id : PracticeSet.newId('e'), title: title.value, level: level.value, task: task.value, solution: solution.value, hint: hint.value, ordered: ordered.input.checked && !change, ids: ids.input.checked && change, columns: shown.length ? columnNames() : ['?'] }, e ? d.exercises.indexOf(e) + 1 : d.exercises.length + 1);
      const { error } = await PracticeSet.examine([db], next, this.run);
      if (error) throw new Error(error);
      this.update({ exercises: e ? d.exercises.map(o => o === e ? next : o) : [...d.exercises, next] });
    } });
    turn++; clearTimeout(timer); halt();
    await running; db.close();
    return done;
  },

  // ---------------------------------------------------------------- results of a class

  results() {
    const groups = new Map(this.reports.map(r => [r.set.id, r.set.title]));
    if (!groups.has(this.group)) this.group = [...groups.keys()][0];
    const mine = this.reports.filter(r => r.set.id === this.group), { exercises, students } = PracticeSet.table(mine);
    const look = (s, e, i) => dialog(`${s.result.student.name}, ${exercises[i].title}`, [el('p', {}, `${PracticeSet.cell(e)}${e.first ? T`, first right answer on ${new Date(e.first).toLocaleString('en-GB')}` : ''}.`.replace(/^./, c => c.toUpperCase())), e.solutionShown ? el('p', {}, T('The solution was shown.')) : null, e.answer ? sqlBlock(e.answer) : null].filter(Boolean), { ok: T('Done') });
    return [el('div', { class: 'row' }, button(T('Back to the exercises'), () => this.show())), el('p', {}, T('Load the result files of your students to see them in one table.')),
      el('p', { class: 'notice' }, T('Students save these files themselves and can edit them. Read them as a report by the student, not as proof.')),
      el('div', { class: 'row' }, button(T('Load result files'), () => this.pickResults(), { class: 'primary' }), button(T('Export as CSV'), () => Files.saveSafely(`${this.fileName(groups.get(this.group))}-results.csv`, '\uFEFF' + PracticeSet.csv(mine)), { disabled: !mine.length }), button(T('Clear the table'), () => { this.reports = []; this.show('results'); }, { disabled: !mine.length }),
        groups.size > 1 ? el('label', { class: 'inline' }, T('Set '), select([...groups], this.group, v => { this.group = v; this.show('results'); }, { id: 'resultSet' })) : null),
      ...(mine.length ? [el('h3', {}, groups.get(this.group)), el('div', { class: 'scroll results' }, plainTable([T('Student'), T('Solved'), ...exercises.map((e, i) => `${i + 1}. ${e.title}`)], students.map(s => [s.result.student.name, `${s.solved} of ${exercises.length}`,
        ...s.cells.map((e, i) => e && (e.tries || e.solved) ? button(`${e.solved ? '✓' : '✗'} ${e.tries}`, () => look(s, e, i), { class: e.solved ? 'solved' : 'unsolved', 'aria-label': `${s.result.student.name}, ${exercises[i].title}: ${PracticeSet.cell(e)}` }) : '–')]))),
        el('p', { class: 'hint' }, T('✓ solved, ✗ not solved, with the number of attempts up to the first right answer. A second file of the same student replaces an older one. The table is gone when the page is closed.'))] : [])];
  }
};
if (typeof module !== 'undefined') module.exports = PracticeSet; else PracticeDesk.start();
