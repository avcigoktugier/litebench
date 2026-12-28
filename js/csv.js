/* csv.js - reading and writing CSV (RFC 4180). No database, no DOM. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
const Csv = (() => {
  /** Parses text into an array of rows, each an array of strings. */
  function parse(text, delimiter = ',', quote = '"') {
    const rows = [];
    let row = [], field = '', quoted = false, started = false;
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);   // byte order mark
    const endField = () => { row.push(field); field = ''; started = false; };
    const endRow = () => {
      endField();
      if (row.length > 1 || row[0] !== '') rows.push(row);     // skip blank lines
      row = [];
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c !== quote) field += c;
        else if (text[i + 1] === quote) { field += quote; i++; }  // "" means one quote
        else quoted = false;
      } else if (c === quote && !started) { quoted = true; started = true; }
      else if (c === delimiter) endField();
      else if (c === '\n') endRow();
      else if (c === '\r') { if (text[i + 1] !== '\n') endRow(); }
      else { field += c; started = true; }
    }
    if (quoted) throw new Error(T('The file ends inside a quoted field. Check the quote character.'));
    if (field !== '' || row.length) endRow();
    return rows;
  }

  /** Picks the separator that appears most often in the first line. */
  function detectDelimiter(text) {
    const line = text.split(/\r?\n/, 1)[0];
    const count = d => line.split(d).length;
    return [',', ';', '\t', '|'].reduce((best, d) => count(d) > count(best) ? d : best);
  }

  /** Chooses INTEGER, REAL or TEXT for a list of strings. Empty strings are ignored. */
  function inferType(values) {
    const used = values.filter(v => v !== '');
    // 007 and 0532... stay text: as numbers they would lose their leading zeros.
    const isInt = v => /^-?(0|[1-9]\d{0,17})$/.test(v);
    const isReal = v => isInt(v) || /^-?(0|[1-9]\d{0,14})\.\d+([eE][+-]?\d+)?$/.test(v);
    if (!used.length) return 'TEXT';
    return used.every(isInt) ? 'INTEGER' : used.every(isReal) ? 'REAL' : 'TEXT';
  }

  function stringify(columns, rows, format = String, { delimiter = ',', quote = '"', newline = '\r\n', header = true } = {}) {
    const cell = v => {
      const s = v === null ? '' : format(v);
      return (s === '' && v !== null) || /[\r\n]/.test(s) || s.includes(quote) || s.includes(delimiter)      // empty text differs from NULL
        ? quote + s.replaceAll(quote, quote + quote) + quote : s;
    };
    return [...(header ? [columns] : []), ...rows].map(r => r.map(cell).join(delimiter)).join(newline) + newline;
  }

  return { parse, detectDelimiter, inferType, stringify };
})();
if (typeof module !== 'undefined') module.exports = Csv;
