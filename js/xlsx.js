/* xlsx.js - reads and writes Excel files. An .xlsx file is a zip archive of XML files. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
const Xlsx = (() => {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
  const crc = bytes => { let c = -1; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const letters = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
  // Control characters are not allowed in XML at all.
  const xml = s => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  /** Joins files into a zip archive without compression. files: [[name, text]] */
  function zip(files) {
    const parts = [], directory = [];
    let offset = 0;
    const header = (size, fill) => { const b = new Uint8Array(size), v = new DataView(b.buffer); fill(v); return b; };
    for (const [name, text] of files) {
      const n = enc.encode(name), data = enc.encode(text), sum = crc(data);
      const common = (v, at) => { v.setUint16(at, 20, true); v.setUint16(at + 2, 0x800, true); v.setUint32(at + 6, 0x5A210000, true); v.setUint32(at + 10, sum, true); v.setUint32(at + 14, data.length, true); v.setUint32(at + 18, data.length, true); v.setUint16(at + 22, n.length, true); };
      parts.push(header(30, v => { v.setUint32(0, 0x04034b50, true); common(v, 4); }), n, data);
      const at = offset;
      directory.push(header(46, v => { v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); common(v, 6); v.setUint32(42, at, true); }), n);
      offset += 30 + n.length + data.length;
    }
    const size = directory.reduce((s, p) => s + p.length, 0);
    const end = header(22, v => { v.setUint32(0, 0x06054b50, true); v.setUint16(8, files.length, true); v.setUint16(10, files.length, true); v.setUint32(12, size, true); v.setUint32(16, offset, true); });
    const all = [...parts, ...directory, end], out = new Uint8Array(offset + size + 22);
    let at = 0;
    for (const p of all) { out.set(p, at); at += p.length; }
    return out;
  }

  /** sheets: [{name, columns, rows}] -> bytes of an .xlsx file */
  function write(sheets) {
    const used = new Set();
    const names = sheets.map(s => {                              // Excel allows 31 characters and forbids some
      const base = s.name.replace(/[\\/?*[\]:]/g, '_').slice(0, 28) || 'Sheet';
      let name = base;
      for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base}_${i}`;
      used.add(name.toLowerCase());
      return name;
    });
    const cell = (v, r, c, style = '') => {
      const ref = letters(c) + r;
      if (v === null) return '';
      if ((typeof v === 'bigint' && Number.isSafeInteger(Number(v)) && String(v).length <= 15) || (typeof v === 'number' && isFinite(v))) return `<c r="${ref}"${style}><v>${v}</v></c>`;
      const text = v instanceof Uint8Array ? SqlText.toHex(v) : String(v);
      return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(text.slice(0, 32767))}</t></is></c>`;
    };
    const sheet = s => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><sheetData>` +
      [s.columns, ...s.rows].map((r, i) => `<row r="${i + 1}">${r.map((v, c) => cell(v, i + 1, c, i ? '' : ' s="1"')).join('')}</row>`).join('') + '</sheetData></worksheet>';
    const X = '<?xml version="1.0" encoding="UTF-8"?>', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006', M = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    return zip([
      ['[Content_Types].xml', `${X}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${M}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${M}styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${M}worksheet+xml"/>`).join('')}</Types>`],
      ['_rels/.rels', `${X}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `${X}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `${X}<Relationships xmlns="${P}/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', `${X}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
      ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheet(s)])
    ]);
  }

  /** Unpacks a zip archive: Map of name -> text */
  async function unzip(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), files = new Map();
    let end = bytes.length - 22;
    while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error(T('This is not an .xlsx file.'));
    let at = v.getUint32(end + 16, true);
    for (let i = v.getUint16(end + 10, true); i > 0; i--) {
      const method = v.getUint16(at + 10, true), size = v.getUint32(at + 20, true), n = v.getUint16(at + 28, true), start = v.getUint32(at + 42, true);
      const name = dec.decode(bytes.subarray(at + 46, at + 46 + n));
      const from = start + 30 + v.getUint16(start + 26, true) + v.getUint16(start + 28, true), data = bytes.subarray(from, from + size);
      if (/\.(xml|rels)$/.test(name)) {
        files.set(name, dec.decode(method === 0 ? data : new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer())));
      }
      at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    }
    return files;
  }

  /** bytes -> [{name, rows}] with every value as text, dates as 2026-01-31 */
  async function read(bytes) {
    const files = await unzip(bytes), parse = n => new DOMParser().parseFromString(files.get(n) || '<x/>', 'text/xml');
    const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];
    const plain = node => tags(node, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join('');
    const strings = tags(parse('xl/sharedStrings.xml'), 'si').map(plain);
    const styles = parse('xl/styles.xml'), formats = Object.fromEntries(tags(styles, 'numFmt').map(f => [f.getAttribute('numFmtId'), f.getAttribute('formatCode')]));
    const xfs = tags(styles, 'cellXfs')[0], isDate = (xfs ? tags(xfs, 'xf') : []).map(x => {
      const id = +x.getAttribute('numFmtId');
      return (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || /[dmyhs]/i.test((formats[id] || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
    });
    const book = parse('xl/workbook.xml'), epoch = tags(book, 'workbookPr')[0]?.getAttribute('date1904') === '1' ? 24107 : 25569;
    const targets = Object.fromEntries(tags(parse('xl/_rels/workbook.xml.rels'), 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target')]));
    return tags(book, 'sheet').map(s => {
      const id = s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'), target = targets[id] || '', rows = [];
      for (const row of tags(parse(target.startsWith('/') ? target.slice(1) : 'xl/' + target), 'row')) {
        const out = [];
        for (const c of tags(row, 'c')) {
          const ref = c.getAttribute('r')?.match(/^[A-Z]+/)?.[0], col = ref ? [...ref].reduce((n, x) => n * 26 + x.charCodeAt(0) - 64, 0) - 1 : out.length;
          const type = c.getAttribute('t'), raw = tags(c, 'v')[0]?.textContent ?? '';
          let value = type === 's' ? strings[raw] ?? '' : type === 'inlineStr' ? plain(c) : type === 'e' ? '' : raw;
          if (!type || type === 'n') {
            if (raw && isDate[+c.getAttribute('s')]) {
              const iso = new Date(Math.round((raw - epoch) * 86400) * 1000).toISOString();
              value = +raw < 1 ? iso.slice(11, 19) : iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
            } else if (/[eE]|\.\d{12,}/.test(raw)) value = String(+(+raw).toPrecision(15));      // 0.1 is stored as 0.10000000000000001
          }
          while (out.length < col) out.push('');
          out[col] = value;
        }
        if (out.some(v => v !== '')) rows.push(out);
      }
      return { name: s.getAttribute('name'), rows };
    }).filter(s => s.rows.length);
  }

  return { write, read, zip };
})();
if (typeof module !== 'undefined') module.exports = Xlsx;
