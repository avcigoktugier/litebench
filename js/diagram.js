/* diagram.js - the Diagram tab: tables and their foreign keys as a drawing. Dragging from one column to another creates a foreign key. */
const Diagram = {
  title: T('Diagram'),
  places: {},                   // {table: [x, y]}, set when the user moves a table
  zoom: 1, WIDTH: 210, ROW: 22, HEAD: 30,

  build() {
    this.canvas = el('div', { class: 'diagram' });
    this.node = el('div', { class: 'diagram-view' },
      el('div', { class: 'tools', role: 'toolbar', 'aria-label': T('Diagram') },
        button(T('Zoom in'), () => this.scale(1.2)), button(T('Zoom out'), () => this.scale(1 / 1.2)), button(T('Arrange'), () => { this.places = {}; this.show(); }),
        button(T('Save as SVG'), () => Dock.savePicture(this.svg, 'diagram', 'svg')), button(T('Save as PNG'), () => Dock.savePicture(this.svg, 'diagram', 'png')), button(T('Print'), () => printNode(App.db.name, this.svg.cloneNode(true)))),
      this.canvas, el('div', { class: 'foot' }, el('span', { class: 'hint' }, T('Move tables by their title, double-click opens them. Drag from a column to a column of another table to create a foreign key.'))));
  },
  scale(f) { this.zoom = Math.min(2.5, Math.max(0.3, this.zoom * f)); this.draw(); },
  show() { this.tables = Analysis.model(App.db); this.draw(); },

  /** Tables that refer to nothing stand on the left, the ones that refer to them further right. */
  arrange() {
    const level = new Map(), visit = (t, path) => {
      if (level.has(t.name)) return level.get(t.name);
      if (path.includes(t.name)) return 0;                        // a circle of references
      const up = t.links.filter(l => l.table !== t.name).map(l => this.tables.find(x => x.name === l.table)).filter(Boolean);
      const n = up.length ? 1 + Math.max(...up.map(u => visit(u, [...path, t.name]))) : 0;
      level.set(t.name, n);
      return n;
    };
    this.tables.forEach(t => visit(t, []));
    // A table that only one level refers to moves next to it, so that its line does not cross other tables.
    for (const t of this.tables) {
      const users = this.tables.filter(x => x !== t && x.links.some(l => l.table === t.name)).map(x => level.get(x.name));
      if (users.length && !t.links.some(l => l.table !== t.name)) level.set(t.name, Math.max(0, Math.min(...users) - 1));
    }
    const wide = Array.from({ length: Math.max(3, Math.max(...level.values()) + 1) }, (_, i) => i);
    const linked = t => t.links.length || this.tables.some(x => x.links.some(l => l.table === t.name)), bottom = [];
    const place = {};
    for (const t of [...this.tables].sort((a, b) => !!linked(b) - !!linked(a))) {
      let x = level.get(t.name);
      if (!linked(t)) x = wide.reduce((a, b) => (bottom[b] || 0) < (bottom[a] || 0) ? b : a, 0);      // lone tables fill the shortest column
      const y = bottom[x] || 20;
      place[t.name] = [20 + x * (this.WIDTH + 90), y];
      bottom[x] = y + this.height(t) + 30;
    }
    return place;
  },
  height(t) { return this.HEAD + t.columns.length * this.ROW + 6; },

  draw() {
    if (!this.tables.length) { this.canvas.replaceChildren(el('p', { class: 'empty' }, T('There is no table yet.'))); return; }
    const s = Dock.svg, auto = this.arrange(), at = t => this.places[t.name] || auto[t.name];
    const W = Math.max(...this.tables.map(t => at(t)[0])) + this.WIDTH + 60, H = Math.max(...this.tables.map(t => at(t)[1] + this.height(t))) + 40;
    const svg = this.svg = s('svg', { width: W * this.zoom, height: H * this.zoom, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': T('Tables and foreign keys') });
    const lines = s('g', {}), short = (text, n) => text.length > n ? text.slice(0, n - 1) + '…' : text;
    const row = (t, column) => at(t)[1] + this.HEAD + (Math.max(0, t.columns.findIndex(c => c.name === column)) + 0.5) * this.ROW + 2;
    const connect = () => {
      lines.replaceChildren();
      for (const t of this.tables) for (const l of t.links) {
        const p = this.tables.find(x => x.name === l.table);
        if (!p) continue;
        const [x1, x2] = [at(t)[0], at(p)[0]], y1 = row(t, l.from), y2 = row(p, l.to), right = x1 > x2 + this.WIDTH, left = x2 > x1 + this.WIDTH;
        const a = right ? x1 : x1 + this.WIDTH, b = right ? x2 + this.WIDTH : left ? x2 : x2 + this.WIDTH, bend = right ? -45 : 45, end = right ? 45 : left ? -45 : 45;
        const path = s('path', { d: `M${a},${y1}C${a + bend},${y1} ${b + end},${y2} ${b},${y2}`, class: 'relation' });
        path.append(s('title', {}, T`${t.name}.${l.from} refers to ${p.name}.${l.to}, on delete ${l.onDelete.toLowerCase()}`));
        lines.append(path, s('circle', { cx: a, cy: y1, r: 3.5, class: 'relation-end' }), s('path', { d: `M${b},${y2}l${right || !left ? 9 : -9},-5v10z`, class: 'relation-end' }));
      }
    };
    svg.append(lines);
    for (const t of this.tables) {
      const g = s('g', { class: 'er-table', transform: `translate(${at(t)})`, 'data-table': t.name }), head = s('rect', { width: this.WIDTH, height: this.HEAD, rx: 3, class: 'er-head' });
      g.append(s('rect', { width: this.WIDTH, height: this.height(t), rx: 3, class: 'er-box' }), head, s('text', { x: 10, y: 20, class: 'er-title' }, short(t.name, 24)));
      t.columns.forEach((c, i) => {
        const y = this.HEAD + i * this.ROW + 2, linked = t.links.some(l => l.from === c.name);
        const hit = s('rect', { x: 1, y, width: this.WIDTH - 2, height: this.ROW, class: 'er-row', 'data-column': c.name });
        hit.addEventListener('pointerdown', e => this.link(e, t, c));
        g.append(hit, s('text', { x: 10, y: y + 15, class: c.pk ? 'er-key' : linked ? 'er-link' : 'er-column' }, short(c.name, 17)), s('text', { x: this.WIDTH - 10, y: y + 15, class: 'er-type', 'text-anchor': 'end' }, short(c.type.toLowerCase(), 10)));
      });
      head.addEventListener('pointerdown', e => {
        const [x, y] = at(t), sx = e.clientX, sy = e.clientY;
        head.setPointerCapture(e.pointerId);
        head.onpointermove = m => { this.places[t.name] = [Math.max(0, x + (m.clientX - sx) / this.zoom), Math.max(0, y + (m.clientY - sy) / this.zoom)]; g.setAttribute('transform', `translate(${at(t)})`); connect(); };
        head.onpointerup = m => { head.onpointermove = head.onpointerup = null; if (Math.abs(m.clientX - sx) + Math.abs(m.clientY - sy) > 3) this.draw(); };
      });
      head.addEventListener('dblclick', () => App.openTable(t.name));
      svg.append(g);
    }
    connect();
    this.canvas.replaceChildren(svg);
  },

  /** Dragging a line from a column to another table. */
  link(e, t, c) {
    if (App.db.readOnly) return;
    e.preventDefault();
    const box = this.svg.getBoundingClientRect(), p = m => [(m.clientX - box.left) / this.zoom, (m.clientY - box.top) / this.zoom], [x, y] = p(e), line = Dock.svg('path', { class: 'relation new' });
    this.svg.append(line);
    line.style.pointerEvents = 'none';
    const move = m => { const [a, b] = p(m); line.setAttribute('d', `M${x},${y}L${a},${b}`); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', async m => {
      removeEventListener('pointermove', move);
      line.remove();
      const hit = document.elementFromPoint(m.clientX, m.clientY)?.closest('.er-row'), to = hit?.dataset.column, table = hit?.closest('.er-table').dataset.table;
      if (!hit || (table === t.name && to === c.name)) return;
      const action = select([['', T('Refuse to delete it')], ['ON DELETE CASCADE', T('Delete the referring rows too')], ['ON DELETE SET NULL', T('Set the reference to NULL')]], '', null, { id: 'onDelete' });
      const done = await dialog(T('Create foreign key'), [el('p', {}, T`${t.name}.${c.name} will refer to ${table}.${to}.`), field(T('When the referred row is deleted'), action)], { ok: T('Create'), onOk: () => {
        const target = this.tables.find(q => q.name === table), column = target.columns.find(q => q.name === to);
        if (!(column.pk && target.columns.filter(q => q.pk).length === 1) && !App.db.query(`SELECT 1 FROM pragma_index_list(?) l WHERE l."unique" AND (SELECT group_concat(name) FROM pragma_index_info(l.name)) = ?`, [table, to], { log: false }).rows.length) throw new Error(T`${table}.${to} must be a primary key or unique.`);
        const def = Ddl.parse(t.sql);
        def.fields.forEach(f => { f.original = f.name; });
        def.fields.find(f => f.name === c.name).fk = { table, column: to, rest: action.value };
        App.db.alterTable(t.name, def);
      } });
      if (done) App.changed(true);
    }, { once: true });
  }
};
