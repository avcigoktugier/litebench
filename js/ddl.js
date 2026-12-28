/* ddl.js - reads and writes CREATE TABLE statements, so that a table can be edited without losing anything.
   No database, no DOM. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined' && !globalThis.SqlText) globalThis.SqlText = require('./sqltext.js');
const Ddl = (() => {
  const STARTS = new Set(['CONSTRAINT', 'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'CHECK', 'DEFAULT', 'COLLATE', 'REFERENCES', 'GENERATED', 'AS']);
  const up = t => t ? (t.kind === 'name' || t.kind === 'string' ? '' : t.text.toUpperCase()) : '';

  /** "a""b"  [a b]  `a`  'a'  ->  the plain name */
  function unquote(text) {
    const q = text[0];
    if (q === '[') return text.slice(1, -1);
    return q === '"' || q === '`' || q === "'" ? text.slice(1, -1).split(q + q).join(q) : text;
  }

  /** Splits tokens at top-level commas. */
  function splitItems(tokens) {
    const items = [[]];
    let depth = 0;
    for (const t of tokens) {
      if (t.text === '(') depth++;
      if (t.text === ')') depth--;
      if (t.text === ',' && depth === 0) items.push([]); else items.at(-1).push(t);
    }
    return items.filter(i => i.length);
  }

  /** Index after the bracket that closes the one at i. */
  function closing(tokens, i) {
    for (let depth = 0; i < tokens.length; i++) {
      if (tokens[i].text === '(') depth++;
      if (tokens[i].text === ')' && --depth === 0) return i + 1;
    }
    throw new Error(T('A bracket is not closed.'));
  }

  /**
   * Returns {name, fields, constraints, withoutRowid, strict}. What has no box of its own in the dialog
   * (named constraints, ON CONFLICT, generated columns) is kept as text in field.extra or constraints.
   */
  function parse(sql) {
    const all = SqlText.tokenize(sql).filter(t => t.kind !== 'space' && t.kind !== 'comment');
    const open = all.findIndex(t => t.text === '(');
    if (open < 1 || up(all[0]) !== 'CREATE') throw new Error(T('This is not a CREATE TABLE statement.'));
    const end = closing(all, open);
    const text = part => part.length ? sql.slice(part[0].start, part.at(-1).start + part.at(-1).text.length) : '';
    const options = all.slice(end).map(up).join(' ');
    const out = { name: unquote(all[open - 1].text), fields: [], constraints: [], withoutRowid: /WITHOUT ROWID/.test(options), strict: /STRICT/.test(options) };

    for (const item of splitItems(all.slice(open + 1, end - 1))) {
      if (['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN'].includes(up(item[0]))) { out.constraints.push(text(item)); continue; }
      let i = 1;
      while (i < item.length && !STARTS.has(up(item[i]))) i = item[i].text === '(' ? closing(item, i) : i + 1;
      const f = { name: unquote(item[0].text), type: text(item.slice(1, i)), notnull: false, pk: false, ai: false, unique: false, dflt: '', check: '', collate: '', fk: null, extra: '' };
      while (i < item.length) {
        const from = i;
        let named = false;
        if (up(item[i]) === 'CONSTRAINT') { named = true; i += 2; }
        const kind = up(item[i++]);
        if (kind === 'DEFAULT') { if (item[i]?.text === '(') i = closing(item, i); else { if (/^[+-]$/.test(item[i].text)) i++; i++; } }
        else if (kind === 'CHECK') i = closing(item, i);
        else if (kind === 'COLLATE') i++;
        else if (kind === 'GENERATED') i++;                                   // ALWAYS, then AS follows as its own part
        else if (kind === 'NOT') i++;
        if (kind === 'AS') i = closing(item, i);
        if (kind === 'REFERENCES') {
          i++;
          if (item[i]?.text === '(') i = closing(item, i);
          while (i < item.length && (['ON', 'MATCH', 'DEFERRABLE'].includes(up(item[i])) || (up(item[i]) === 'NOT' && up(item[i + 1]) === 'DEFERRABLE'))) {
            const w = up(item[i]);
            if (w === 'ON') { i += 2; i += ['SET', 'NO'].includes(up(item[i])) ? 2 : 1; }
            else if (w === 'MATCH') i += 2;
            else { i += w === 'NOT' ? 2 : 1; if (up(item[i]) === 'INITIALLY') i += 2; }
          }
        } else while (i < item.length && !STARTS.has(up(item[i]))) i++;       // ASC, AUTOINCREMENT, ON CONFLICT x, STORED
        const part = item.slice(from, i), words = part.map(up).join(' '), raw = text(part);
        if (!named && /^PRIMARY KEY( AUTOINCREMENT)?$/.test(words) && !f.pk) { f.pk = true; f.ai = words.endsWith('T'); }
        else if (!named && words === 'NOT NULL') f.notnull = true;
        else if (!named && words === 'NULL') { /* allowed and without meaning */ }
        else if (!named && words === 'UNIQUE') f.unique = true;
        else if (!named && kind === 'DEFAULT' && !f.dflt) f.dflt = text(part.slice(1));
        else if (!named && kind === 'CHECK' && !f.check && !/ON CONFLICT/.test(words)) f.check = text(part.slice(2, -1));
        else if (!named && kind === 'COLLATE' && !f.collate) f.collate = unquote(part[1].text);
        else if (!named && kind === 'REFERENCES' && !f.fk) f.fk = reference(part, text);
        else f.extra = (f.extra + ' ' + raw).trim();
      }
      out.fields.push(f);
    }

    // Simple table constraints are shown as ticks and boxes of their columns.
    out.constraints = out.constraints.filter(c => {
      const t = SqlText.tokenize(c).filter(x => x.kind !== 'space' && x.kind !== 'comment');
      const inside = t.slice(t.findIndex(x => x.text === '(') + 1, t.findIndex(x => x.text === ')'));
      const names = inside.filter(x => x.text !== ',').map(x => unquote(x.text));
      const fields = names.map(n => out.fields.find(f => f.name.toLowerCase() === n.toLowerCase()));
      if (fields.some(f => !f)) return true;
      const inOrder = fields.every((f, i) => !i || out.fields.indexOf(f) > out.fields.indexOf(fields[i - 1]));
      if (up(t[0]) === 'PRIMARY' && t.at(-1).text === ')' && inOrder && t.filter(x => x.text === '(').length === 1) { fields.forEach(f => { f.pk = true; }); return false; }
      if (up(t[0]) === 'FOREIGN' && fields.length === 1 && !fields[0].fk) {
        const r = t.slice(t.findIndex(x => up(x) === 'REFERENCES'));
        fields[0].fk = reference(r, part => part.length ? c.slice(part[0].start, part.at(-1).start + part.at(-1).text.length) : '');
        return false;
      }
      return true;
    });
    return out;
  }

  /** REFERENCES table (column) ON DELETE CASCADE  ->  {table, column, rest} */
  function reference(part, text) {
    const hasColumn = part[2]?.text === '(';
    return { table: unquote(part[1].text), column: hasColumn ? unquote(part[3].text) : '', rest: text(part.slice(hasColumn ? 5 : 2)) };
  }

  /** Accepts  0   'text'   (expression)   CURRENT_DATE   and quotes everything else as text. */
  function defaultSql(text) {
    const t = text.trim();
    return /^([+-]?\d+(\.\d+)?|x?'([^']|'')*'|"[^"]*"|\([\s\S]*\)|NULL|TRUE|FALSE|CURRENT_(DATE|TIME|TIMESTAMP))$/i.test(t) ? t : SqlText.literal(t);
  }

  function build(name, fields, { constraints = [], withoutRowid = false, strict = false } = {}) {
    const id = SqlText.ident, pk = fields.filter(f => f.pk), ai = fields.find(f => f.ai);
    if (ai && (pk.length !== 1 || !ai.pk || ai.type.toUpperCase() !== 'INTEGER')) throw new Error(T('Auto-increment needs an INTEGER column that is the only primary key.'));
    if (ai && withoutRowid) throw new Error(T('Auto-increment does not work in a WITHOUT ROWID table.'));
    const lines = fields.map(f => ['\t' + id(f.name), f.type, f.notnull && 'NOT NULL', f.ai && 'PRIMARY KEY AUTOINCREMENT', f.unique && 'UNIQUE',
      f.dflt && 'DEFAULT ' + defaultSql(f.dflt), f.check && `CHECK (${f.check})`, f.collate && 'COLLATE ' + f.collate, f.extra].filter(Boolean).join(' '));
    if (pk.length && !ai) lines.push(`\tPRIMARY KEY (${pk.map(f => id(f.name)).join(', ')})`);
    for (const f of fields) if (f.fk) lines.push(`\tFOREIGN KEY (${id(f.name)}) REFERENCES ${id(f.fk.table)}${f.fk.column ? ` (${id(f.fk.column)})` : ''}${f.fk.rest ? ' ' + f.fk.rest : ''}`);
    lines.push(...constraints.filter(c => c.trim()).map(c => '\t' + c.trim()));
    const options = [withoutRowid && 'WITHOUT ROWID', strict && 'STRICT'].filter(Boolean).join(', ');
    return `CREATE TABLE ${id(name)} (\n${lines.join(',\n')}\n)${options && ' ' + options}`;
  }

  /** Replaces column names inside an expression. map: {old: new} */
  function renameIn(text, map) {
    return SqlText.tokenize(text).map(t => {
      if (t.kind !== 'word' && t.kind !== 'name') return t.text;
      const key = Object.keys(map).find(k => k.toLowerCase() === unquote(t.text).toLowerCase());
      return key === undefined ? t.text : SqlText.ident(map[key]);
    }).join('');
  }

  return { parse, build, defaultSql, unquote, renameIn };
})();
if (typeof module !== 'undefined') module.exports = Ddl;
