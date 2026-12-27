/* grid.js - the data table used by Browse Data and Execute SQL. */
class Grid {
  /**
   * options: onSelect(row, col), onEdit(row, col, text) -> true when accepted, canEdit(col),
   *          onSort(col), onFilter(col, text)
   */
  constructor(options = {}) {
    this.o = options;
    this.columns = []; this.rows = [];
    this.cell = null;              // [row, col] of the active cell
    this.marked = new Set();       // rows selected through their row number
    this.head = el('thead'); this.body = el('tbody');
    this.table = el('table', { class: 'grid', tabIndex: 0, onkeydown: e => this.key(e) }, this.head, this.body);
    this.node = el('div', { class: 'grid-wrap' }, this.table);
    this.body.addEventListener('mousedown', e => this.press(e));
    this.body.addEventListener('dblclick', e => { const p = this.locate(e.target); if (p) this.edit(...p); });
  }

  /** columns: [{name, type, pk}], sort: {name, descending} */
  setColumns(columns, { sort = null, filters = null } = {}) {
    this.columns = columns;
    const arrow = c => sort?.name === c.name ? (sort.descending ? ' ▼' : ' ▲') : '';
    const names = el('tr', {}, el('th', { class: 'num' }), columns.map((c, i) => el('th', {
      scope: 'col', title: [c.type, c.pk && 'primary key'].filter(Boolean).join(', '),
      'aria-sort': arrow(c) ? (sort.descending ? 'descending' : 'ascending') : undefined
    }, this.o.onSort ? button(c.name + arrow(c), () => this.o.onSort(i), { class: 'plain' + (c.pk ? ' pk' : '') }) : c.name)));
    const boxes = this.o.onFilter && el('tr', { class: 'filters' }, el('th', { class: 'num' }), columns.map((c, i) => el('th', {},
      el('input', { type: 'text', placeholder: 'Filter', 'aria-label': 'Filter ' + c.name, value: filters?.[c.name] || '',
        oninput: e => this.o.onFilter(i, e.target.value) }))));
    this.head.replaceChildren(names, ...(boxes ? [boxes] : []));
  }

  setRows(rows, firstNumber = 1) {
    this.rows = rows;
    this.marked.clear();
    this.body.replaceChildren(...rows.map((r, i) => el('tr', {},
      el('th', { scope: 'row', class: 'num' }, String(firstNumber + i)), r.map(v => Grid.fill(el('td'), v)))));
    if (this.cell && this.cell[0] >= rows.length) this.cell = null;
    this.paint();
  }

  static fill(td, v) {
    td.className = v === null ? 'null' : v instanceof Uint8Array ? 'blob' : typeof v === 'string' ? '' : 'number';
    const text = v instanceof Uint8Array ? `BLOB, ${v.length.toLocaleString('en')} bytes` : Database.text(v);
    td.textContent = text.length > 300 ? text.slice(0, 300) + '…' : text;
    return td;
  }

  td(row, col) { return this.body.rows[row]?.cells[col + 1]; }

  locate(target) {
    const td = target.closest('td');
    return td && !td.querySelector('input') ? [td.parentNode.rowIndex - this.head.rows.length, td.cellIndex - 1] : null;
  }

  press(e) {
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
    if (p) this.select(...p);
  }

  select(row, col) {
    if (row < 0 || col < 0 || row >= this.rows.length || col >= this.columns.length) return;
    this.cell = [row, col]; this.marked.clear();
    this.paint();
    this.td(row, col).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.o.onSelect?.(row, col);
  }

  /** Row indexes that "Delete Record" applies to. */
  selectedRows() { return this.marked.size ? [...this.marked].sort((a, b) => a - b) : this.cell ? [this.cell[0]] : []; }

  paint() {
    this.body.querySelectorAll('.active, .marked').forEach(n => n.classList.remove('active', 'marked'));
    for (const r of this.marked) this.body.rows[r]?.classList.add('marked');
    if (this.cell && !this.marked.size) this.td(...this.cell)?.classList.add('active');
  }

  key(e) {
    if (e.target !== this.table) return;
    const [row, col] = this.cell || [-1, 0];
    const move = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (move) this.select(row + move[0], col + move[1]);
    else if (e.key === 'Enter' && this.cell) this.edit(row, col);
    else if (e.key === 'c' && (e.ctrlKey || e.metaKey) && this.cell && !getSelection().toString()) {
      navigator.clipboard?.writeText(Database.text(this.rows[row][col])).catch(() => {});
    } else return;
    e.preventDefault();
  }

  edit(row, col) {
    const v = this.rows[row][col];
    if (!this.o.canEdit?.(col)) return;
    if (v instanceof Uint8Array || (typeof v === 'string' && /[\r\n]/.test(v))) { toast('Use the Edit Cell panel for this value.'); return; }
    const td = this.td(row, col), old = v === null ? '' : Database.text(v);
    let done = false;
    const finish = (save, next) => {
      if (done) return;
      done = true;
      const text = input.value;
      Grid.fill(td, v);
      this.table.focus({ preventScroll: true });
      if (save && text !== old) this.o.onEdit(row, col, text);
      if (next) { this.select(row, col + next); if (this.cell[1] === col + next) this.edit(row, col + next); }
    };
    const input = el('input', {
      type: 'text', value: old, 'aria-label': this.columns[col].name, onblur: () => finish(true),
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
    input.focus(); input.select();
  }
}
