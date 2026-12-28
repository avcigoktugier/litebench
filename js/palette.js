/* palette.js - Ctrl+K: one search box that finds and runs every command, table, exercise and SQL editor. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined') globalThis.Database = require('./database.js');

const Palette = {
  // ---------------------------------------------------------------- matching, no screen needed
  // An item is {key, group, label, name, ...}: group and label are what is shown, name is the table in "Browse members".

  words: query => Database.fold(query).split(/[\s›>,]+/).filter(Boolean),

  /** Where a word sits decides its rank. Returns 3 for the start of the text, 2 for the start of a word, 1 for inside, 0 for not found. */
  place(text, word) {
    let best = 0;
    for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1)) {
      if (!i) return 3;
      if (!/[\p{L}\p{N}]/u.test(text[i - 1])) return 2;
      best = 1;
    }
    return best;
  },

  /** True when a word of the text starts like the typed word, apart from one wrong, missing, extra or swapped letter. */
  nearly(text, word) {
    return word.length > 3 && text.split(/[^\p{L}\p{N}]+/u).some(t => {
      let i = 0;
      while (i < word.length && word[i] === t[i]) i++;
      const a = word.slice(i), b = t.slice(i);
      return i > 0 && (b.startsWith(a.slice(1)) || b.slice(1).startsWith(a.slice(1)) || b.slice(1).startsWith(a) || (a[0] === b[1] && a[1] === b[0] && b.slice(2).startsWith(a.slice(2))));
    });
  },

  /** 0 when a word is missing, otherwise higher is better. Folded texts are kept in the item, because every key press asks again. */
  score(item, words, loose = false) {
    const f = item.folded ??= { label: Database.fold(item.label), name: Database.fold(item.name ?? item.label), group: Database.fold(item.group || '') };
    let sum = 0;
    for (const w of words) {
      const own = Math.max(Palette.place(f.label, w), Palette.place(f.name, w)), points = own ? [0, 2, 5, 7][own] : [0, 1, 3, 3][Palette.place(f.group, w)];
      if (!points && !(loose && Palette.nearly(`${f.group} ${f.label}`, w))) return 0;
      sum += points || 1;
    }
    const phrase = words.join(' ');
    for (const t of new Set([f.label, f.name])) sum += t === phrase ? 8 : t.startsWith(phrase) ? 3 : 0;
    return sum;
  },

  /** The items that contain every word, best first. Typing errors are only forgiven when nothing matches exactly. recent: keys, newest first. */
  search(items, query, recent = []) {
    const words = Palette.words(query), age = item => { const i = recent.indexOf(item.key); return i < 0 ? recent.length : i; };
    if (!words.length) return [];
    const find = loose => items.map((item, at) => ({ item, at, score: Palette.score(item, words, loose) })).filter(x => x.score);
    const exact = find(false), hits = exact.length ? exact : find(true);
    return hits.sort((a, b) => b.score - a.score || age(a.item) - age(b.item) || a.item.label.length - b.item.label.length || a.at - b.at).map(x => x.item);
  },

  // ---------------------------------------------------------------- collecting

  /** Only shortcuts that the title of the button does not already give. */
  KEYS: { [T('Undo')]: 'Ctrl+Z', [T('Redo')]: 'Ctrl+Y', [[T('Execute SQL'), T('Edit'), T('Find and replace')].join(' › ')]: 'Ctrl+F', [[T('Execute SQL'), T('Edit'), T('Comment or uncomment')].join(' › ')]: 'Ctrl+/' },
  shortcut(key, title = '') { return Palette.KEYS[key] ?? title.match(/((Ctrl|Shift|Alt)\+\S+|F\d+)( or \S+)?$/)?.[0] ?? ''; },

  /** Why a button is disabled, as far as the program knows it. */
  reason(label) {
    const { db } = App;
    if (db.readOnly && ![T('Undo'), T('Redo'), T('Revert Changes'), T('Browse Table')].includes(label)) return T('The database is read-only');
    if (label === T('Compact Database')) return T('Write or revert the changes first');
    return { [T('Write Changes')]: T('No changes to write'), [T('Revert Changes')]: T('No pending changes'), [T('Undo')]: T('Nothing to undo'), [T('Redo')]: T('Nothing to redo') }[label] || T('Not possible for what is selected');
  },

  /** Reads the commands from the buttons that are really there, so a new menu entry is found without being listed here. */
  buttons(root, view = null) {
    return [...root.querySelectorAll(view ? '.tools button, .row > button, .editor-tabs > button' : 'button')].filter(b => !b.hidden && !b.matches('.menu-button, #openPalette')).map(node => {
      const menu = node.closest('.menu')?.querySelector('.menu-button').textContent, label = node.getAttribute('aria-label') || node.textContent;
      const group = [view?.title, menu].filter(Boolean).join(' › '), key = [group, label].filter(Boolean).join(' › ');
      return { key, group, label, node, keys: Palette.shortcut(key, node.title), off: node.disabled ? Palette.reason(label) : '', run: () => Palette.press(key, label, view) };
    });
  },

  /** Browse Data can show several windows: the commands are those of the window in use. */
  root: view => view.active?.node || view.node,

  /** Clicks the button itself. It is looked up again, because showing its tab may have built the toolbar anew. */
  press(key, label, view) {
    if (view && App.tab !== view) App.show(view);
    const now = Palette.buttons(view ? Palette.root(view) : $('#toolbar'), view).find(c => c.key === key);
    if (now && !now.off) now.node.click(); else toast(`${label}: ${(now?.off || T('Not available right now')).replace(/^./, c => c.toLocaleLowerCase(Lang.current))}.`);
  },

  /** Everything that can be chosen now. A part that fails, for example on a damaged schema, does not take the others with it. */
  collect() {
    const items = [], part = fn => { try { items.push(...fn()); } catch { /* the other parts still work */ } };
    part(() => Palette.buttons($('#toolbar')));
    part(() => App.views.map((v, i) => ({ group: T('Tab'), label: v.title, keys: i < 6 ? `Alt+${i + 1}` : '', run: () => App.show(v) })));
    for (const v of App.views) part(() => {
      if (v === Tools) return [];                                                       // its buttons belong to the open tool, see Tools.LIST below
      if (v !== App.tab && [Structure, Browse, Pragmas].includes(v)) v.show(true);      // these build their toolbar when shown, true: only the toolbar
      return Palette.buttons(Palette.root(v), v);
    });
    part(() => Tools.LIST.map(([id, label]) => ({ group: T('Tools'), label, run: () => { App.show(Tools); Tools.open(id); } })));
    part(() => [...Dock.tabs.children].map(b => ({ group: T('Side panel'), label: b.textContent, run: () => {
      if (document.body.classList.contains('no-dock')) App.show(Browse);                // Diagram and Tools hide the side panel
      b.click(); b.focus();
    } })));
    part(() => ['main', ...App.db.attached.map(a => a.schema)].flatMap(s => App.db.objects(s)).filter(o => ['table', 'view'].includes(o.type) && o.kind !== 'shadow').flatMap(o => {
      const name = Database.label(o.name), group = o.type === 'view' ? T('View') : T('Table');
      return [{ group, name, label: T`Browse ${name}`, run: () => { App.openTable(o.name); Browse.grid.table.focus({ preventScroll: true }); } },
        { group, name, label: T`Structure of ${name}`, run: () => { Structure.selected = o; App.show(Structure); Structure.tree.querySelector('.selected .name')?.focus(); } }];
    }));
    part(() => Execute.editors.map((e, i) => ({ key: `SQL editor › ${i} ${e.name}`, group: T('SQL editor'), label: e.name, run: () => { App.show(Execute); Execute.open(i); Execute.input.focus(); } })));
    part(() => Practice.EXERCISES.map(e => ({ group: `${T('SQL practice')} › ${e.level}`, label: e.title, run: () => {
      if (Runner.busy && Tools.checking) Runner.stop();
      Tools.learned.current = e.id; Tools.keepLearned();
      App.show(Tools); Tools.open('practice'); $('#answer').focus();
    } })));
    for (const item of items) item.key ??= `${item.group} › ${item.label}`;
    return items;
  },

  // ---------------------------------------------------------------- recently used

  recent() { try { const r = JSON.parse(localStorage.getItem('litebench-commands')); return Array.isArray(r) ? r : []; } catch { return []; } },
  remember(key) { try { localStorage.setItem('litebench-commands', JSON.stringify([key, ...Palette.recent().filter(k => k !== key)].slice(0, 8))); } catch { /* storage is blocked or full */ } },

  // ---------------------------------------------------------------- the box

  LIMIT: 60,
  node: null,

  start() {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform), keys = mac ? 'Cmd+K' : 'Ctrl+K';
    $('#toolbar').prepend(button(T('Search commands'), () => Palette.open(), { id: 'openPalette', title: keys, 'aria-haspopup': 'dialog', 'aria-keyshortcuts': mac ? 'Meta+K' : 'Control+K' }));
    // Caught on the way down, before an editor or a cell sees it. On a Mac Ctrl+K stays what it is there: delete to the end of the line.
    addEventListener('keydown', e => {
      if (e.key.toLowerCase() !== 'k' || e.altKey || e.shiftKey || !(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      e.preventDefault(); e.stopPropagation();
      if (e.repeat) return;
      if (Palette.node) Palette.close(); else Palette.open();
    }, true);
  },

  /** Not over another dialog: that one waits for an answer, and a command would change the page behind it. */
  open() {
    if (Palette.node || $('dialog') || !App.db) return;
    const at = document.activeElement;
    // A cell being edited and an open menu disappear when they lose the focus, so remember what stays.
    Palette.back = at.closest('td.editing')?.closest('table') || at.closest('.menu')?.querySelector('.menu-button') || at;
    Palette.input = el('input', { type: 'text', id: 'paletteInput', role: 'combobox', placeholder: T('Type a command, table or exercise'), 'aria-label': T('Search commands'), 'aria-autocomplete': 'list', 'aria-controls': 'paletteList', 'aria-describedby': 'paletteHint',
      'aria-expanded': 'false', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, oninput: () => Palette.update(), onkeydown: e => Palette.key(e) });
    Palette.list = el('ul', { id: 'paletteList', role: 'listbox', 'aria-label': T('Commands'), onmousedown: e => e.preventDefault() });      // the focus stays in the box
    Palette.hint = el('p', { id: 'paletteHint', class: 'hint', role: 'status' });
    const node = Palette.node = el('dialog', { class: 'palette', 'aria-label': T('Search commands'), onclose: () => { if (Palette.node === node) Palette.close(); }, onmousedown: e => { if (e.target === node) { e.preventDefault(); Palette.close(); } } },
      el('div', { class: 'palette-head' }, Palette.input, button(T('Close'), () => Palette.close(), { class: 'plain' })), Palette.list, Palette.hint);
    document.body.append(node);
    node.showModal();
    Palette.input.focus();
    Palette.items = Palette.collect();
    Palette.used = Palette.recent();
    Palette.update();
  },

  /** Also runs after Escape, which the browser handles itself. That event comes late: the box may be open again by then. */
  close() {
    const { node, back } = Palette;
    if (!node) return;
    Palette.node = Palette.items = Palette.hits = null;
    node.close(); node.remove();
    if (back.isConnected) back.focus({ preventScroll: true });
  },

  update() {
    const query = Palette.input.value, typed = Palette.words(query).length, known = new Map(Palette.items.map(i => [i.key, i]));
    const used = Palette.used.map(k => known.get(k)).filter(Boolean);
    const all = typed ? Palette.search(Palette.items, query, Palette.used) : [...new Set([...used, ...Palette.items.filter(i => i.group === T('Tab'))])];
    Palette.hits = all.slice(0, Palette.LIMIT);
    Palette.list.replaceChildren(...Palette.hits.map((h, i) => el('li', { role: 'option', id: 'palette-' + i, title: h.key, 'aria-disabled': h.off ? 'true' : null, onclick: () => Palette.choose(i), onmousemove: () => { if (Palette.at !== i) Palette.select(i, false); } },
      el('span', { class: 'what' }, h.group && el('span', { class: 'where' }, h.group + ' › '), h.label), h.off ? el('small', {}, h.off) : h.keys && el('kbd', {}, h.keys))));
    Palette.list.hidden = !all.length;
    Palette.input.setAttribute('aria-expanded', String(!!all.length));
    Palette.hint.textContent = !typed ? T`${used.length ? T('Recently used first. ') : ''}Type part of a name, in any order: csv exp`
      : !all.length ? T('Nothing found. Try fewer letters.') : all.length > Palette.LIMIT ? T`${all.length} found, the best ${Palette.LIMIT} are shown.` : T`${all.length} found. Enter runs the marked one.`;
    Palette.select(0);
  },

  select(i, scroll = true) {
    Palette.at = i;
    [...Palette.list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    const li = Palette.list.children[i];
    if (!li) { Palette.input.removeAttribute('aria-activedescendant'); return; }
    Palette.input.setAttribute('aria-activedescendant', li.id);
    if (scroll) li.scrollIntoView({ block: 'nearest' });
  },

  key(e) {
    const n = Palette.hits.length, to = { ArrowDown: (Palette.at + 1) % n, ArrowUp: (Palette.at - 1 + n) % n, PageDown: Math.min(n - 1, Palette.at + 8), PageUp: Math.max(0, Palette.at - 8) }[e.key];
    if (e.isComposing) return;
    if (to !== undefined) { if (n) Palette.select(to); }
    else if (e.key === 'Enter') Palette.choose(Palette.at);
    else return;
    e.preventDefault();
  },

  /** Closes first, so that the command finds the page as if its own button had been pressed, and may open a dialog or a file picker. */
  choose(i) {
    const item = Palette.hits[i];
    if (!item) return;
    if (item.off) { Palette.hint.textContent = `${item.label}: ${item.off}.`; return; }
    Palette.close();
    Palette.remember(item.key);
    attempt(item.run);
    if (document.activeElement === document.body) App.tab.tabButton.focus({ preventScroll: true });      // what had the focus went away with its tab
  }
};
if (typeof module !== 'undefined') module.exports = Palette;
