/* grid.js - the data table used by Browse Data and Execute SQL. */
class Grid {
  /**
   * options: onSelect(row, col), onEdit(row, col, text), canEdit(col), onSort(col, add), onFilter(col, text), onPaste(row, col, matrix),
   *          onClear(cells), onMenu(col, event), onFollow(row, col), onResize(col, width), onRange(summary), style(row, col), name
   */
  constructor(options = {}) {
    this.o = options;
    this.columns = []; this.rows = []; this.shown = null;
    this.cell = null;              // [row, col] of the active cell
    this.corner = null;            // the other corner of a selected block
    this.marked = new Set();       // rows selected through their row number
    this.head = el('thead'); this.body = el('tbody');
    this.table = el('table', { class: 'grid', tabIndex: 0, onkeydown: e => this.key(e) }, this.head, this.body);
    this.node = el('div', { class: 'grid-wrap' }, this.table);
    this.body.addEventListener('mousedown', e => this.press(e));
    this.body.addEventListener('mouseover', e => { if (this.dragging && e.buttons === 1) { const p = this.locate(e.target); if (p) { this.corner = p; this.paint(); } } });
    addEventListener('mouseup', () => { this.dragging = false; });
    this.body.addEventListener('dblclick', e => { const p = this.locate(e.target); if (p) this.edit(...p); });
    this.head.addEventListener('contextmenu', e => { const th = e.target.closest('th'); if (th?.cellIndex && this.o.onMenu) { e.preventDefault(); this.o.onMenu(th.cellIndex - 1, e); } });
    this.table.addEventListener('copy', e => { if (e.target.tagName !== 'INPUT' && this.cell) { e.preventDefault(); e.clipboardData.setData('text/plain', this.selectionText()); } });
    this.table.addEventListener('paste', e => {
      if (e.target.tagName === 'INPUT' || !this.cell || !this.o.onPaste) return;
      e.preventDefault();
      this.o.onPaste(...this.cell, Csv.parse(e.clipboardData.getData('text/plain'), '\t'));
    });
  }

  /** columns: [{name, type, pk, fk, at, width}], at = position of the value in a row. sort: [{name, descending}] */
  setColumns(columns, { sort = [], filters = null, freeze = 0 } = {}) {
    this.columns = columns.map((c, i) => ({ at: i, ...c }));
    this.freeze = freeze;
    const arrow = c => { const i = sort.findIndex(s => s.name === c.name); return i < 0 ? '' : (sort[i].descending ? ' ▼' : ' ▲') + (sort.length > 1 ? i + 1 : ''); };
    const names = el('tr', {}, el('th', { class: 'num' }), this.columns.map((c, i) => {
      const th = el('th', { scope: 'col', title: [c.type, c.pk && T('primary key'), c.fk && T`refers to ${c.fk}`].filter(Boolean).join(', '), 'aria-sort': arrow(c) ? (arrow(c).includes('▼') ? 'descending' : 'ascending') : undefined },
        this.o.onSort ? button(c.name + arrow(c), e => this.o.onSort(i, e.ctrlKey || e.metaKey || e.shiftKey), { class: 'plain' + (c.pk ? ' pk' : '') }) : c.name,
        this.o.onSummary && !c.noFilter && button('', () => this.o.onSummary(c.name), { class: 'plain summary-button', 'aria-label': T`Summary of ${c.name}`, title: T('Summary of this column'), 'data-column': c.name }), el('span', { class: 'resize', onpointerdown: e => this.resize(e, i) }));
      if (c.width) th.style.minWidth = th.style.maxWidth = c.width + 'px';
      return th;
    }));
    const boxes = this.o.onFilter && el('tr', { class: 'filters' }, el('th', { class: 'num' }), this.columns.map((c, i) => el('th', {},
      c.noFilter ? null : el('input', { type: 'text', placeholder: T('Filter'), 'aria-label': T('Filter ') + c.name, value: filters?.[c.name] || '', oninput: e => this.o.onFilter(i, e.target.value) }))));
    this.head.replaceChildren(names, ...(boxes ? [boxes] : []));
  }

  resize(e, i) {
    e.preventDefault(); e.stopPropagation();
    const th = this.head.rows[0].cells[i + 1], start = e.clientX, width = th.offsetWidth, handle = e.target;
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = m => {
      const w = Math.max(40, width + m.clientX - start);
      th.style.minWidth = th.style.maxWidth = w + 'px';
      this.columns[i].width = w;
      for (const r of this.body.rows) r.cells[i + 1].style.maxWidth = w + 'px';
    };
    handle.onpointerup = () => { handle.onpointermove = handle.onpointerup = null; this.o.onResize?.(i, this.columns[i].width); this.pin(); };
  }

  /** shown[row] = {column name: formatted text} for columns with a display format */
  setRows(rows, firstNumber = 1, shown = null) {
    this.rows = rows; this.shown = shown; this.first = firstNumber;
    this.marked.clear(); this.corner = null;
    this.body.replaceChildren(...rows.map((_, r) => el('tr', {}, el('th', { scope: 'row', class: 'num' }, String(firstNumber + r)), this.columns.map((_, c) => this.fill(el('td'), r, c)))));
    if (this.cell && (this.cell[0] >= rows.length || this.cell[1] >= this.columns.length)) this.cell = null;
    this.paint(); this.pin();
  }

  /** Keeps the first columns in place while the others scroll. */
  pin() {
    if (!this.freeze || !this.head.rows[0]) return;
    let left = this.head.rows[0].cells[0].offsetWidth;
    for (let c = 1; c <= this.freeze; c++) {
      const width = this.head.rows[0].cells[c]?.offsetWidth || 0;
      for (const row of [...this.head.rows, ...this.body.rows]) if (row.cells[c]) { row.cells[c].classList.add('frozen'); row.cells[c].style.insetInlineStart = left + 'px'; }
      left += width;
    }
  }

  value(row, col) { const { at, get } = this.columns[col]; return get ? get(row) : this.rows[row][at]; }

  fill(td, row, col) {
    const v = this.value(row, col), column = this.columns[col], shown = this.shown?.[row]?.[column.name];
    td.className = v === null ? 'null' : v instanceof Uint8Array ? 'blob' : typeof v === 'string' ? '' : 'number';
    if (column.fk && v !== null) td.classList.add('link');
    if (v instanceof Uint8Array && Prefs.images && Dock.imageType(v)) { td.replaceChildren(Dock.image(v)); return td; }
    const text = shown !== undefined ? (shown === null ? Prefs.nullText : Database.text(shown)) : v === null ? Prefs.nullText : v instanceof Uint8Array ? Prefs.blobText || T`BLOB, ${v.length.toLocaleString('en')} bytes` : Database.text(v);
    td.textContent = text.length > Prefs.symbolLimit ? text.slice(0, Prefs.symbolLimit) + '…' : text;
    td.removeAttribute('style');
    if (column.width) td.style.maxWidth = column.width + 'px';
    Object.assign(td.style, this.o.style?.(row, col));
    return td;
  }

  td(row, col) { return this.body.rows[row]?.cells[col + 1]; }

  locate(target) {
    const td = target.closest('td');
    return td && !td.querySelector('input') ? [td.parentNode.rowIndex - this.head.rows.length, td.cellIndex - 1] : null;
  }

  press(e) {
    if (e.button) return;
    const head = e.target.closest('th.num');
    if (head) {
      const row = head.parentNode.rowIndex - this.head.rows.length;
      if (e.shiftKey && this.anchor !== undefined) {
        this.marked.clear();
        for (let i = Math.min(row, this.anchor); i <= Math.max(row, this.anchor); i++) this.marked.add(i);
      } else {
        if (!e.ctrlKey && !e.metaKey) this.marked.clear();
        if (!this.marked.delete(row)) this.marked.add(row);
        this.anchor = row;
      }
      e.preventDefault();
      this.table.focus({ preventScroll: true });
      this.paint();
      return;
    }
    const p = this.locate(e.target);
    if (!p) return;
    if ((e.ctrlKey || e.metaKey) && this.columns[p[1]].fk && this.o.onFollow) { e.preventDefault(); this.o.onFollow(...p); return; }
    if (e.shiftKey && this.cell) { e.preventDefault(); this.table.focus({ preventScroll: true }); this.corner = p; this.marked.clear(); this.paint(); return; }
    this.dragging = true;
    this.select(...p);
  }

  select(row, col) {
    if (row < 0 || col < 0 || row >= this.rows.length || col >= this.columns.length) return;
    this.cell = [row, col]; this.corner = null; this.marked.clear();
    this.paint();
    this.td(row, col).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.o.onSelect?.(row, col);
  }

  /** Row indexes that "Delete Record" applies to. */
  selectedRows() {
    if (this.marked.size) return [...this.marked].sort((a, b) => a - b);
    const b = this.block();
    return b ? Array.from({ length: b.r2 - b.r1 + 1 }, (_, i) => b.r1 + i) : [];
  }

  /** The selected rectangle of cells. */
  block() {
    if (this.marked.size) { const r = this.selectedRows(); return { rows: r, r1: r[0], r2: r.at(-1), c1: 0, c2: this.columns.length - 1 }; }
    if (!this.cell) return null;
    const [r, c] = this.cell, [r0, c0] = this.corner || this.cell, b = { r1: Math.min(r, r0), r2: Math.max(r, r0), c1: Math.min(c, c0), c2: Math.max(c, c0) };
    return { ...b, rows: Array.from({ length: b.r2 - b.r1 + 1 }, (_, i) => b.r1 + i) };
  }
  cells() { const b = this.block(); return b ? b.rows.flatMap(r => Array.from({ length: b.c2 - b.c1 + 1 }, (_, i) => [r, b.c1 + i])) : []; }

  /** The selection for the clipboard: tab-separated, as INSERT statements, or with column names. */
  selectionText(kind = 'plain') {
    const b = this.block();
    if (!b) return '';
    const names = this.columns.slice(b.c1, b.c2 + 1).map(c => c.name), rows = b.rows.map(r => names.map((_, i) => this.value(r, b.c1 + i)));
    if (kind === 'insert') return rows.map(r => `INSERT INTO ${Database.table(this.o.name?.() || 'table_name')} (${names.map(SqlText.ident).join(', ')}) VALUES (${r.map(SqlText.literal).join(', ')});`).join('\n');
    const cell = v => { const s = v === null ? '' : Database.text(v); return rows.length * names.length > 1 && /[\t\r\n"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return [...(kind === 'names' ? [names] : []), ...rows].map(r => r.map(cell).join('\t')).join('\n');
  }

  paint() {
    this.body.querySelectorAll('.active, .marked, .picked').forEach(n => n.classList.remove('active', 'marked', 'picked'));
    for (const r of this.marked) this.body.rows[r]?.classList.add('marked');
    const many = this.marked.size || this.corner;
    if (this.corner) for (const [r, c] of this.cells()) this.td(r, c)?.classList.add('picked');
    if (this.cell && !this.marked.size) this.td(...this.cell)?.classList.add('active');
    this.o.onRange?.(many ? this.summary() : '');
  }

  /** Count, sum, average, minimum and maximum of the selected cells. */
  summary() {
    const values = this.cells().map(([r, c]) => this.value(r, c)), numbers = values.filter(v => typeof v === 'bigint' || typeof v === 'number').map(Number);
    const f = n => n.toLocaleString('en', { maximumFractionDigits: 4 }), sum = numbers.reduce((a, b) => a + b, 0);
    return T`${values.length} cells` + (numbers.length ? T`, sum ${f(sum)}, average ${f(sum / numbers.length)}, min ${f(numbers.reduce((a, b) => Math.min(a, b)))}, max ${f(numbers.reduce((a, b) => Math.max(a, b)))}` : '');
  }

  key(e) {
    if (e.target !== this.table) return;
    const [row, col] = this.cell || [-1, 0];
    const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Home: [0, -col], End: [0, this.columns.length - 1 - col], PageUp: [-Math.min(row, 20), 0], PageDown: [Math.min(20, this.rows.length - 1 - row), 0] }[e.key];
    if (move && e.shiftKey && this.cell) {
      const [r, c] = this.corner || this.cell, to = [r + move[0], c + move[1]];
      if (this.td(...to)) { this.corner = to; this.marked.clear(); this.paint(); this.td(...to).scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
    } else if (move) this.select(row + move[0], col + move[1]);
    else if ((e.key === 'Enter' || e.key === 'F2') && this.cell) this.edit(row, col);
    else if ((e.key === 'Delete' || e.key === 'Backspace') && this.cell && this.o.onClear) this.o.onClear(this.cells());
    else if (e.key === 'a' && (e.ctrlKey || e.metaKey) && this.rows.length) { this.cell = [0, 0]; this.corner = [this.rows.length - 1, this.columns.length - 1]; this.marked.clear(); this.paint(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && this.cell && this.o.onEdit) this.edit(row, col, e.key);
    else return;
    e.preventDefault();
  }

  edit(row, col, typed = null) {
    if (!this.o.canEdit?.(col)) return;
    const v = this.value(row, col);
    if (v instanceof Uint8Array || (typeof v === 'string' && /[\r\n]/.test(v))) { toast(T('Use the Edit Cell panel for this value.')); return; }
    const td = this.td(row, col), old = v === null ? '' : Database.text(v);
    let done = false;
    const finish = (save, next, away = null) => {
      if (done) return;
      done = true;
      const text = input.value;
      this.fill(td, row, col); this.pin();
      if (!away || this.node.contains(away)) this.table.focus({ preventScroll: true });      // not when the user has clicked something else
      if (save && text !== old) this.o.onEdit(row, col, text);
      if (next) { this.select(row, col + next); if (this.cell?.[1] === col + next) this.edit(row, col + next); }
    };
    const input = el('input', {
      type: 'text', value: typed ?? old, 'aria-label': this.columns[col].name, onblur: e => finish(true, 0, e.relatedTarget),
      onkeydown: e => {
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
        else if (e.key === 'Tab') finish(true, e.shiftKey ? -1 : 1);
        else return;
        e.preventDefault(); e.stopPropagation();
      }
    });
    td.classList.add('editing');
    td.replaceChildren(input);
    input.focus();
    if (typed === null) input.select();
  }
}
