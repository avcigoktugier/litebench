/* analysis.js - the tools DB Browser does not have: compare, profile, search, index advice, sample rows,
   documentation and explained errors. Works on Database objects, no DOM. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined' && !globalThis.Database) globalThis.Database = require('./database.js');
const Analysis = {
  quiet: { log: false },

  // ---------------------------------------------------------------- compare two databases

  /** Differences that lead from database a to database b. Rows are matched by primary key, or by rowid. */
  compare(a, b, limit = 200000) {
    const list = db => new Map(db.objects().filter(o => o.sql && o.kind !== 'shadow').map(o => [o.type + ' ' + o.name, o]));
    const A = list(a), B = list(b), out = { schema: [], tables: [] };
    for (const [k, o] of A) if (!B.has(k)) out.schema.push({ change: 'removed', type: o.type, name: o.name, before: o.sql });
    for (const [k, o] of B) {
      if (!A.has(k)) out.schema.push({ change: 'added', type: o.type, name: o.name, after: o.sql });
      else if (A.get(k).sql !== o.sql) out.schema.push({ change: 'changed', type: o.type, name: o.name, before: A.get(k).sql, after: o.sql });
    }
    const names = [...new Set([...A.values(), ...B.values()].filter(o => o.type === 'table').map(o => o.name))];
    for (const name of names) {
      const t = Analysis.compareTable(A.has('table ' + name) ? a : null, B.has('table ' + name) ? b : null, name, limit);
      if (t.added.length || t.removed.length || t.changed.length || t.skipped) out.tables.push(t);
    }
    return out;
  },

  compareTable(a, b, name, limit) {
    const out = { name, key: [], columns: [], added: [], removed: [], changed: [], skipped: false };
    const read = db => {
      if (!db) return null;
      const info = db.describe(name), pk = info.columns.filter(c => c.pk).sort((x, y) => x.pk - y.pk).map(c => c.name);
      return { info, pk, count: Number(db.value(`SELECT count(*) FROM ${SqlText.ident(name)}`)) };
    };
    const A = read(a), B = read(b);
    if (Math.max(A?.count || 0, B?.count || 0) > limit) { out.skipped = true; return out; }
    const names = x => x.info.columns.filter(c => !c.generated).map(c => c.name);
    out.columns = A && B ? names(B).filter(c => names(A).includes(c)) : names(A || B);
    const pk = (B || A).pk;
    const usePk = pk.length && (!A || !B || A.pk.join() === B.pk.join());
    out.key = usePk ? pk : [];
    const key = usePk ? pk.map(SqlText.ident) : ((B || A).info.key.length ? (B || A).info.key : ['NULL']);
    const rows = db => new Map((db ? db.query(`SELECT ${[...key, ...out.columns.map(SqlText.ident)].join(', ')} FROM ${SqlText.ident(name)}`, [], Analysis.quiet).rows : [])
      .map(r => [r.slice(0, key.length).map(SqlText.literal).join(), { key: r.slice(0, key.length), row: r.slice(key.length) }]));
    const RA = rows(a), RB = rows(b);
    for (const [k, x] of RA) if (!RB.has(k)) out.removed.push(x);
    for (const [k, y] of RB) {
      const x = RA.get(k);
      if (!x) out.added.push(y);
      else {
        const cells = out.columns.map((c, i) => i).filter(i => SqlText.literal(x.row[i]) !== SqlText.literal(y.row[i]));
        if (cells.length) out.changed.push({ key: y.key, before: x.row, after: y.row, cells });
      }
    }
    out.keySql = key;
    return out;
  },

  /** The SQL that turns database a into database b. */
  patch(diff) {
    const id = SqlText.ident, lit = SqlText.literal, out = [], where = (t, k) => t.keySql.map((c, i) => `${c} IS ${lit(k[i])}`).join(' AND ');
    for (const s of diff.schema) if (s.change === 'removed') out.push(`DROP ${s.type.toUpperCase()} IF EXISTS ${id(s.name)};`);
    for (const s of diff.schema) {
      if (s.change === 'added' && s.type === 'table') out.push(s.after + ';');
      if (s.change === 'changed' && s.type === 'table') out.push(`-- The definition of table ${s.name} differs. Use Modify Table to change it:\n-- ${s.after.replace(/\n/g, '\n-- ')}`);
    }
    for (const t of diff.tables) {
      const cols = [...(t.key.length || t.keySql?.[0] === 'NULL' ? [] : t.keySql || []), ...t.columns.map(id)].join(', ');
      const gone = diff.schema.some(s => s.change === 'removed' && s.type === 'table' && s.name === t.name);
      if (!gone) for (const r of t.removed) out.push(`DELETE FROM ${id(t.name)} WHERE ${where(t, r.key)};`);
      for (const r of t.changed) out.push(`UPDATE ${id(t.name)} SET ${r.cells.map(i => `${id(t.columns[i])} = ${lit(r.after[i])}`).join(', ')} WHERE ${where(t, r.key)};`);
      for (const r of t.added) out.push(`INSERT INTO ${id(t.name)} (${cols}) VALUES (${[...(t.key.length ? [] : r.key), ...r.row].map(lit).join(', ')});`);
    }
    for (const s of diff.schema) if (s.type !== 'table' && s.change !== 'removed') out.push((s.change === 'changed' ? `DROP ${s.type.toUpperCase()} ${id(s.name)};\n` : '') + s.after + ';');
    return out.join('\n');
  },

  // ---------------------------------------------------------------- data quality

  /** Facts and warnings for each column of a table. */
  profile(db, table) {
    const from = Database.table(table), info = db.describe(table), one = sql => db.query(sql, [], Analysis.quiet).rows[0], all = sql => db.query(sql, [], Analysis.quiet).rows;
    const total = Number(one(`SELECT count(*) FROM ${from}`)[0]);
    const columns = info.columns.map(c => {
      const n = SqlText.ident(c.name), affinity = Database.affinity(c.type);
      const [filled, distinct, min, max, avg, texts, numbers, blobs, spaces, blank, numeric] = one(`SELECT count(${n}), count(DISTINCT ${n}), min(${n}), max(${n}),
        avg(CASE WHEN typeof(${n}) IN ('integer', 'real') THEN ${n} END), sum(typeof(${n}) = 'text'), sum(typeof(${n}) IN ('integer', 'real')), sum(typeof(${n}) = 'blob'),
        sum(typeof(${n}) = 'text' AND ${n} <> trim(${n})), sum(typeof(${n}) = 'text' AND trim(${n}) = ''),
        sum(typeof(${n}) = 'text' AND ${n} <> '' AND ${n} NOT GLOB '*[^0-9.]*' AND ${n} NOT GLOB '0[0-9]*') FROM ${from}`).map(v => typeof v === 'bigint' ? Number(v) : v);
      const top = blobs ? [] : all(`SELECT ${n}, count(*) FROM ${from} WHERE ${n} IS NOT NULL GROUP BY ${n} HAVING count(*) > 1 ORDER BY 2 DESC, 1 LIMIT 5`).map(r => [r[0], Number(r[1])]);
      const warnings = [], nulls = total - filled;
      if (total && !filled) warnings.push(T('Every value is empty.'));
      else if (nulls && nulls / total > 0.5) warnings.push(T`${Math.round(100 * nulls / total)}% of the values are empty.`);
      if (texts && numbers) warnings.push(T`Text and numbers are mixed (${texts} text, ${numbers} number).`);
      if (['INTEGER', 'REAL'].includes(affinity) && texts) warnings.push(T`${texts} values are text in a number column.`);
      if (spaces) warnings.push(T`${spaces} values start or end with a space.`);
      if (blank) warnings.push(T`${blank} values are blank text instead of NULL.`);
      if (affinity === 'TEXT' && numeric && numeric === texts && total > 2) warnings.push(T('All values are numbers, but the type is text: sorting puts 10 before 9.'));
      if (filled > 2 && distinct === 1) warnings.push(T('Every row has the same value.'));
      if (texts && !blobs && distinct > 1 && distinct < 5000) {
        const folded = Number(one(`SELECT count(DISTINCT fold(trim(${n}))) FROM ${from}`)[0]);
        if (folded < distinct) warnings.push(T`${distinct - folded} values differ from another one only in case, accents or spaces.`);
      }
      let histogram = null;
      if (numbers && !texts && !blobs && distinct > 5 && !c.pk && typeof min !== 'string' && max > min) {
        const bins = new Array(12).fill(0);
        for (const [b, k] of all(`SELECT min(11, CAST((${n} - ${min}) * 12.0 / (${max} - ${min}) AS INTEGER)), count(*) FROM ${from} WHERE ${n} IS NOT NULL GROUP BY 1`)) bins[Number(b)] = Number(k);
        histogram = bins;
      }
      return { ...c, filled, nulls, distinct, min, max, avg, top, warnings, histogram };
    });
    const warnings = [], data = info.columns.filter(c => !c.pk).map(c => SqlText.ident(c.name));
    if (total && data.length) {
      const copies = Number(one(`SELECT coalesce(sum(n - 1), 0) FROM (SELECT count(*) AS n FROM ${from} GROUP BY ${data.join(', ')} HAVING count(*) > 1)`)[0]);
      if (copies) warnings.push(T`${copies} rows repeat another row in every column except the key.`);
    }
    if (info.kind === 'table') {
      if (!info.columns.some(c => c.pk)) warnings.push(T('The table has no primary key.'));
      const [schema, t] = Database.split(table);
      const fks = db.query('SELECT "from", "table" FROM pragma_foreign_key_list(?, ?)', [t, schema], Analysis.quiet).rows;
      const leading = db.query('SELECT (SELECT name FROM pragma_index_info(l.name) WHERE seqno = 0) FROM pragma_index_list(?, ?) l', [t, schema], Analysis.quiet).rows.flat();
      for (const [col, parent] of fks) if (!leading.includes(col) && !info.columns.find(c => c.name === col)?.pk) warnings.push(T`The foreign key ${col} (to ${parent}) has no index, which slows down joins and deletes.`);
    }
    return { table, total, columns, warnings };
  },

  // ---------------------------------------------------------------- search in every table

  /** Finds text anywhere, ignoring case and accents. Returns [{table, column, count, samples}] */
  search(db, text) {
    const out = [], needle = Database.fold(text);
    for (const table of db.tableNames({ views: false })) {
      const info = db.describe(table);
      if (!info.columns.length) continue;
      const sums = info.columns.map(c => `sum(instr(fold(${SqlText.ident(c.name)}), ?1) > 0)`).join(', ');
      const counts = db.query(`SELECT ${sums} FROM ${Database.table(table)}`, [needle], Analysis.quiet).rows[0];
      info.columns.forEach((c, i) => {
        if (!counts[i]) return;
        const n = SqlText.ident(c.name);
        out.push({ table, column: c.name, count: Number(counts[i]), samples: db.query(`SELECT DISTINCT ${n} FROM ${Database.table(table)} WHERE instr(fold(${n}), ?1) > 0 LIMIT 3`, [needle], Analysis.quiet).rows.flat() });
      });
    }
    return out;
  },

  // ---------------------------------------------------------------- index advice

  /**
   * Tries indexes for a SELECT and keeps those SQLite would really use. Nothing is left behind.
   * Returns {before, after, indexes: [{table, columns, sql}], plan: [before, after]}
   */
  adviseIndexes(db, sql) {
    const words = new Set(SqlText.tokenize(sql).filter(t => t.kind === 'word' || t.kind === 'name').map(t => Ddl.unquote(t.text).toLowerCase()));
    const tables = db.objects().filter(o => o.type === 'table' && o.kind === 'table' && o.name !== 'sqlite_sequence');
    const plan = () => db.query('EXPLAIN QUERY PLAN ' + sql, [], Analysis.quiet).rows.map(r => r[3]);
    const time = () => {
      const t = [0, 1, 2].map(() => { const t0 = performance.now(); db.query(sql, [], Analysis.quiet); return performance.now() - t0; });
      return t.sort((a, b) => a - b)[1];
    };
    const used = plan().join(' ').toLowerCase();                    // a view in the query names its tables only in the plan
    const before = plan(), beforeMs = time(), tried = new Map(), readOnly = db.readOnly, wasPending = db.pending;
    if (readOnly) throw new Error(T('This needs a database that is not read-only.'));
    db.beginPending();
    db.db.run('SAVEPOINT advice');
    try {
      for (const t of tables) {
        const info = db.describe(t.name);
        if (!words.has(t.name.toLowerCase()) && !used.includes(t.name.toLowerCase())) continue;
        const leading = db.query('SELECT (SELECT name FROM pragma_index_info(l.name) WHERE seqno = 0) FROM pragma_index_list(?) l', [t.name], Analysis.quiet).rows.flat();
        for (const c of info.columns) {
          if (!words.has(c.name.toLowerCase()) || leading.includes(c.name) || (c.pk && c.type.toUpperCase() === 'INTEGER')) continue;
          const name = `advice_${tried.size + 1}`;
          db.db.run(`CREATE INDEX ${name} ON ${SqlText.ident(t.name)} (${SqlText.ident(c.name)})`);
          tried.set(name, { table: t.name, column: c.name });
        }
      }
      let after = plan();
      const good = [...tried.keys()].filter(n => after.some(l => new RegExp(`\\b${n}\\b`).test(l)));
      for (const n of tried.keys()) if (!good.includes(n)) db.db.run(`DROP INDEX ${n}`);
      after = plan();
      const afterMs = good.length ? time() : beforeMs;
      const pretty = l => l.replace(/advice_\d+/g, n => { const t = tried.get(n); return t ? `${t.table}_by_${t.column}` : n; });
      return {
        before: beforeMs, after: afterMs, plan: [before, after.map(pretty)],
        indexes: good.map(n => ({ ...tried.get(n), sql: Database.createIndexSql({ name: `${tried.get(n).table}_by_${tried.get(n).column}`, table: tried.get(n).table, columns: [{ name: tried.get(n).column }] }) }))
      };
    } finally {
      db.db.run('ROLLBACK TO advice; RELEASE advice');
      if (!wasPending) db.endPending();
    }
  },

  // ---------------------------------------------------------------- sample rows

  FIRST: 'Elif Mert Zeynep Emre Defne Kerem Selin Burak Deniz Ozan Derya Arda Ceren Umut Melis Onur Emma Liam Noah Mia Lucas Ada'.split(' '),
  LAST: 'Yılmaz Kaya Demir Çelik Şahin Aydın Arslan Koç Kurt Polat Smith Garcia Miller Rossi Novak Weber'.split(' '),
  CITIES: 'İstanbul Ankara İzmir Bursa Antalya Adana Trabzon Berlin Paris London Madrid Rome'.split(' '),
  WORDS: 'blue quick river paper light stone garden music winter summer small open silver north bright simple early quiet'.split(' '),

  /** Invents a value that suits the name and type of a column. */
  invent(column, n, random) {
    const pick = a => a[Math.floor(random() * a.length)], int = (a, b) => a + Math.floor(random() * (b - a + 1));
    const name = column.name.toLowerCase(), affinity = Database.affinity(column.type), has = (...w) => w.some(x => name.includes(x));
    const date = () => new Date(Date.UTC(2024, 0, 1) + int(0, 1000) * 864e5).toISOString().slice(0, 10);
    if (affinity === 'INTEGER') return has('year', 'yil') ? int(1950, 2026) : has('age', 'yas') ? int(18, 80) : /^(is|has)_|active|aktif/.test(name) ? int(0, 1) : has('stock', 'quantity', 'count', 'copies', 'adet') ? int(0, 200) : int(1, 1000);
    if (affinity === 'REAL' || affinity === 'NUMERIC') {
      if (/DATE|TIME/i.test(column.type)) return date();
      return has('rate', 'score', 'puan') ? int(0, 100) / 10 : int(100, 50000) / 100;
    }
    if (affinity === 'BLOB' && column.type) return Uint8Array.from({ length: 8 }, () => int(0, 255));
    if (has('mail')) return `${Database.fold(pick(Analysis.FIRST))}.${Database.fold(pick(Analysis.LAST))}${n}@example.com`;
    if (has('phone', 'tel', 'gsm')) return `0555 000 ${String(n % 10000).padStart(4, '0')}`;
    if (has('date', 'tarih', 'created', 'updated', 'joined', '_at', '_on', 'birth')) return date();
    if (has('city', 'sehir', 'town')) return pick(Analysis.CITIES);
    if (has('country', 'ulke')) return pick(['Türkiye', 'Germany', 'France', 'Italy', 'Spain']);
    if (has('url', 'web', 'site')) return `https://example.com/${pick(Analysis.WORDS)}-${n}`;
    if (has('first', 'ad_')) return pick(Analysis.FIRST);
    if (has('last', 'surname', 'soyad')) return pick(Analysis.LAST);
    if (has('title', 'subject', 'baslik', 'product')) { const w = `${pick(Analysis.WORDS)} ${pick(Analysis.WORDS)}`; return w[0].toUpperCase() + w.slice(1); }
    if (has('name', 'isim', 'author')) return `${pick(Analysis.FIRST)} ${pick(Analysis.LAST)}`;
    if (has('note', 'comment', 'text', 'desc', 'message', 'yorum')) return Array.from({ length: int(4, 9) }, () => pick(Analysis.WORDS)).join(' ');
    return `${pick(Analysis.WORDS)} ${n}`;
  },

  /** Adds invented rows. Foreign keys get values that exist; rows that break a rule are tried again. */
  addSampleRows(db, table, count, seed = 1) {
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const info = db.describe(table), fks = db.query('SELECT "from", "table", "to" FROM pragma_foreign_key_list(?)', [table], Analysis.quiet).rows;
    const parents = Object.fromEntries(fks.map(([from, parent, to]) => {
      const target = to || db.describe(parent).columns.find(c => c.pk)?.name;
      const values = db.query(`SELECT ${SqlText.ident(target)} FROM ${SqlText.ident(parent)} LIMIT 5000`, [], Analysis.quiet).rows.flat();
      if (!values.length && info.columns.find(c => c.name === from).notnull && parent !== table) throw new Error(T`Fill the table ${parent} first: ${from} refers to it.`);
      return [from, values];
    }));
    const pk = info.columns.filter(c => c.pk), auto = c => pk.length === 1 && c.pk && c.type.toUpperCase() === 'INTEGER';
    const columns = info.columns.filter(c => !c.generated && !auto(c));
    const start = Number(db.value(`SELECT count(*) FROM ${SqlText.ident(table)}`));
    return db.change(() => {
      const st = db.db.prepare(columns.length ? `INSERT INTO ${SqlText.ident(table)} (${columns.map(c => SqlText.ident(c.name)).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})` : `INSERT INTO ${SqlText.ident(table)} DEFAULT VALUES`);
      let done = 0, failed = 0, last = '';
      try {
        while (done < count) {
          const row = columns.map(c => parents[c.name] ? (parents[c.name].length ? parents[c.name][Math.floor(random() * parents[c.name].length)] : null) : Analysis.invent(c, start + done + failed + 1, random));
          try { st.run(row); done++; }
          catch (e) { last = e.message; if (++failed > count * 5 + 50) throw new Error(T`Only ${done} rows fit the rules of this table. ${last}`); }
        }
      } finally { st.free(); }
      return done;
    }, T`Add ${count} sample rows to ${table}`);
  },

  // ---------------------------------------------------------------- documentation

  /** Columns, keys and links of all tables: the input of the diagram and of the documentation. */
  model(db) {
    const tables = db.objects().filter(o => o.type === 'table' && ['table', 'virtual'].includes(o.kind) && o.name !== 'sqlite_sequence').map(o => {
      const info = db.describe(o.name);
      const links = db.query('SELECT "from", "table", "to", on_delete, on_update FROM pragma_foreign_key_list(?)', [o.name], Analysis.quiet).rows
        .map(([from, table, to, onDelete, onUpdate]) => ({ from, table, to, onDelete, onUpdate }));
      return { name: o.name, sql: o.sql, columns: info.columns, links };
    });
    for (const t of tables) for (const l of t.links) {
      const target = tables.find(x => x.name.toLowerCase() === l.table.toLowerCase());
      if (target) { l.table = target.name; l.to ||= target.columns.find(c => c.pk)?.name; }
    }
    return tables;
  },

  documentation(db) {
    const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const out = [`# ${db.name}`, ''], tables = Analysis.model(db);
    out.push(T`${tables.length} tables. Generated by LiteBench.`, '');
    for (const t of tables) {
      out.push(`## ${t.name}`, '', `${Number(db.value(`SELECT count(*) FROM ${SqlText.ident(t.name)}`))} ${T('rows')}`, '', T('| Column | Type | Key | Required | Default | Refers to |'), '| --- | --- | --- | --- | --- | --- |');
      for (const c of t.columns) {
        const l = t.links.find(x => x.from === c.name);
        out.push(`| ${cell(c.name)} | ${cell(c.type)} | ${c.pk ? T('primary') : ''} | ${c.notnull ? T('yes') : ''} | ${cell(c.dflt)} | ${l ? cell(`${l.table}.${l.to}`) : ''} |`);
      }
      out.push('');
    }
    for (const [type, title] of [['index', T('Indices')], ['view', T('Views')], ['trigger', T('Triggers')]]) {
      const list = db.objects().filter(o => o.type === type && o.sql);
      if (list.length) out.push(`## ${title}`, '', ...list.flatMap(o => [`**${o.name}**`, '', '```sql', o.sql, '```', '']));
    }
    return out.join('\n');
  },

  // ---------------------------------------------------------------- explained errors

  /** Adds what the message means and, for a misspelt name, what was probably meant. */
  explain(db, message) {
    const near = (word, names) => {
      const distance = (a, b) => {
        let row = Array.from({ length: b.length + 1 }, (_, i) => i);
        for (let i = 1; i <= a.length; i++) row = row.reduce((next, _, j) => { next.push(j ? Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1])) : i); return next; }, []);
        return row[b.length];
      };
      const best = [...new Set(names)].map(n => [distance(word.toLowerCase(), n.toLowerCase()), n]).sort((a, b) => a[0] - b[0])[0];
      return best && best[0] <= Math.max(1, Math.ceil(word.length / 3)) ? best[1] : null;
    };
    let m, hint = '';
    if ((m = message.match(/no such table: (?:\w+\.)?(.+)/))) { const n = near(m[1], db.tableNames().map(Database.label)); hint = n ? T`Did you mean ${n}?` : T('See Database Structure for the tables of this file.'); }
    else if ((m = message.match(/no such column: (?:[^.]+\.)?(.+)/))) {
      const all = db.tableNames().flatMap(t => { try { return db.describe(t).columns.map(c => c.name); } catch { return []; } });
      const word = m[1].replace(/ - .*/, ''), n = near(word, all);
      hint = n && n !== word ? T`Did you mean ${n}?` : T("If this is text, put it in single quotes: 'text'.");
    }
    else if (/FOREIGN KEY constraint failed/.test(message)) hint = T('The row refers to a row that does not exist, or other rows still refer to it.');
    else if ((m = message.match(/UNIQUE constraint failed: (.+)/))) hint = T`Another row already has this value in ${m[1]}.`;
    else if ((m = message.match(/NOT NULL constraint failed: (.+)/))) hint = T`${m[1]} needs a value.`;
    else if ((m = message.match(/CHECK constraint failed: (.+)/))) hint = T`The value breaks this rule: ${m[1]}`;
    else if ((m = message.match(/ambiguous column name: (.+)/))) hint = T`More than one table has this column. Write table.${m[1]}.`;
    else if (/incomplete input/.test(message)) hint = T('The statement stops too early. Is a bracket or a quote still open?');
    else if ((m = message.match(/near "(.+)": syntax error/))) hint = T`Look just before ${m[1]}: a comma, a keyword or a quote may be missing.`;
    else if (/misuse of aggregate/.test(message)) hint = T('Conditions on count(), sum() and the like belong in HAVING, not in WHERE.');
    return hint;
  }
};
if (typeof module !== 'undefined') module.exports = Analysis;
