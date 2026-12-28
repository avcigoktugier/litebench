/* sqltext.js - helpers that work on SQL as text. No database, no DOM. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
const SqlText = (() => {
  const KEYWORDS = new Set(`ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT
    BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS
    CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DETACH
    DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT EXISTS EXPLAIN FAIL FILTER FOLLOWING FOR FOREIGN FROM FULL
    GENERATED GLOB GROUP HAVING IF IGNORE IMMEDIATE IN INDEX INNER INSERT INSTEAD INTERSECT INTO IS ISNULL
    JOIN KEY LEFT LIKE LIMIT MATCH NATURAL NOT NOTHING NOTNULL NULL OF OFFSET ON OR ORDER OUTER OVER
    PARTITION PLAN PRAGMA PRIMARY QUERY RAISE RECURSIVE REFERENCES REINDEX RELEASE RENAME REPLACE RESTRICT
    RETURNING RIGHT ROLLBACK ROW ROWS SAVEPOINT SELECT SET TABLE TEMP TEMPORARY THEN TO TRANSACTION TRIGGER
    UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT`.split(/\s+/));

  // Each alternative is one kind of token. Unclosed strings and comments run to the end of the text.
  const TOKEN = new RegExp([
    /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))/,                       // 1 comment
    /([xX]?'(?:[^']|'')*(?:'|$))/,                             // 2 string or blob literal
    /("(?:[^"]|"")*(?:"|$)|`(?:[^`]|``)*(?:`|$)|\[[^\]]*(?:\]|$))/, // 3 quoted name
    /((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/,                  // 4 number
    /([\p{L}_][\p{L}\p{N}_$]*)/,                               // 5 word
    /(\s+)/,                                                   // 6 space
    /([\s\S])/                                                 // 7 anything else
  ].map(r => r.source).join('|'), 'gu');
  const KINDS = ['comment', 'string', 'name', 'number', 'word', 'space', 'other'];

  /** Splits SQL into tokens: [{kind, text, start}]. Joining the texts gives the input back. */
  function tokenize(sql) {
    const out = [];
    for (const m of sql.matchAll(TOKEN)) {
      let kind = KINDS[m.slice(1).findIndex(g => g !== undefined)];
      if (kind === 'word' && KEYWORDS.has(m[0].toUpperCase())) kind = 'keyword';
      out.push({ kind, text: m[0], start: m.index });
    }
    return out;
  }

  /**
   * Splits a script into statements: [{sql, start, end, line, keyword}].
   * A semicolon inside a string, a comment or a trigger body does not end a statement.
   * A trigger ends at the sequence  ; END ;  (the same rule sqlite3_complete() uses).
   */
  function splitStatements(script) {
    const out = [];
    let words = [], first = null, last = '', beforeLast = '', end = 0;
    const flush = () => {
      if (first !== null) {
        out.push({
          sql: script.slice(first, end), start: first, end,
          line: script.slice(0, first).split('\n').length, keyword: words[0] || ''
        });
      }
      words = []; first = null; last = beforeLast = '';
    };
    for (const t of tokenize(script)) {
      if (t.kind === 'space' || t.kind === 'comment') continue;
      const up = t.text.toUpperCase();
      if (up === ';') {
        const isTrigger = /^(EXPLAIN )?(QUERY PLAN )?CREATE (TEMP |TEMPORARY )?TRIGGER/.test(words.join(' '));
        if (first === null) continue;                       // empty statement
        if (!isTrigger || (last === 'END' && beforeLast === ';')) { flush(); continue; }
      }
      if (first === null) first = t.start;
      if (words.length < 6) words.push(up);
      beforeLast = last; last = up; end = t.start + t.text.length;
    }
    flush();
    return out;
  }

  /** Quotes a table or column name:  my"col  ->  "my""col"  */
  const ident = name => '"' + String(name).replace(/"/g, '""') + '"';

  /** Writes a JavaScript value as an SQL literal. */
  function literal(v) {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'bigint') return String(v);
    if (typeof v === 'number') return v === Infinity ? '9e999' : v === -Infinity ? '-9e999' : realText(v);
    if (v instanceof Uint8Array) return "X'" + toHex(v) + "'";
    return "'" + String(v).replace(/'/g, "''") + "'";
  }

  /** REAL values keep a decimal point, so 2.0 is never confused with the integer 2. */
  function realText(n) {
    const s = String(n);
    return /^-?\d+$/.test(s) ? s + '.0' : s;
  }

  const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();

  function fromHex(text) {
    const clean = text.replace(/\s+/g, '');
    if (!/^([0-9a-f]{2})*$/i.test(clean)) throw new Error(T('Not valid hexadecimal: use pairs of 0-9 and A-F.'));
    return Uint8Array.from(clean.match(/../g) || [], h => parseInt(h, 16));
  }

  /** Lays out SQL: one clause per line, one column per line in long lists, keywords in capitals. */
  function format(sql) {
    const BREAK = /^(SELECT|FROM|WHERE|GROUP|HAVING|ORDER|LIMIT|UNION|EXCEPT|INTERSECT|VALUES|SET|RETURNING|LEFT|RIGHT|INNER|CROSS|FULL|NATURAL|JOIN|ON|AND|OR)$/;
    return splitStatements(sql).map(s => {
      if (/^CREATE$/.test(s.keyword)) return s.sql + ';';       // definitions are kept as they were written
      let out = '', depth = 0, before = '', between = false;
      const stack = [];
      const line = extra => { out = out.trimEnd() + '\n' + '  '.repeat(stack.length + (extra || 0)); };
      for (const t of tokenize(s.sql)) {
        if (t.kind === 'space') { if (out && !/[\s(]$/.test(out)) out += ' '; continue; }
        const word = t.kind === 'keyword' ? t.text.toUpperCase() : '';
        if (t.kind === 'comment') { out += t.text; if (t.text.startsWith('--')) line(); continue; }
        if (word === 'BETWEEN') between = true;
        if (t.text === '(') { depth++; out += '('; before = '('; continue; }
        if (t.text === ')') { if (stack.at(-1) === depth) { stack.pop(); line(); } depth--; out = out.replace(/ $/, '') + ')'; before = ')'; continue; }
        const inBrackets = depth > (stack.at(-1) || 0);
        if (word === 'SELECT' && before === '(') { stack.push(depth); line(); }
        else if (BREAK.test(word) && out.trim() && !inBrackets && !(word === 'AND' && between) && !(word === 'JOIN' && /^(LEFT|RIGHT|INNER|CROSS|FULL|NATURAL|OUTER)$/.test(before)) && !(word === 'ON' && before === 'CONFLICT') && !(word === 'FROM' && before === 'DISTINCT') && before !== 'BY') {
          if (!(word === 'SELECT' && /^(EXPLAIN|PLAN|ALL|AS)$/.test(before)) && !(word === 'ON')) line(/^(AND|OR)$/.test(word) ? 1 : 0);
        }
        if (word === 'AND') between = false;
        out += word || t.text;
        if (t.text === ',' && !inBrackets) line(1);
        before = word || t.text;
      }
      return out.trimEnd() + ';';
    }).join('\n\n') + '\n';
  }

  return { KEYWORDS, format, tokenize, splitStatements, ident, literal, realText, toHex, fromHex };
})();
if (typeof module !== 'undefined') module.exports = SqlText;
