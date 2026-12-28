/* ui.js - small building blocks for the screen: elements, dialogs, messages, pager. */
const $ = selector => document.querySelector(selector);

/** el('button', {class: 'x', onclick: f}, 'text', otherElement). Text is never read as HTML. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k in node && k !== 'list' && !k.startsWith('aria')) node[k] = v;
    else node.setAttribute(k === 'class' ? 'class' : k, v === true ? '' : v);
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}

const button = (label, onclick, props = {}) => el('button', { type: 'button', onclick, ...props }, label);
const select = (options, value, onchange, props = {}) => {
  const node = el('select', { onchange: e => onchange?.(e.target.value), ...props },
    options.map(o => { const [v, text] = Array.isArray(o) ? o : [o, o]; return el('option', { value: v }, text); }));
  if (value !== undefined && value !== null) node.value = value;
  return node;
};
const field = (label, input, hint) => el('label', { class: 'field' }, el('span', {}, label), input, hint && el('small', {}, hint));
const check = (label, checked, props = {}) => {
  const input = el('input', { type: 'checkbox', checked, ...props });
  return { input, node: el('label', { class: 'check' }, input, label) };
};

function toast(message, isError = false) {
  if (isError && App.db) { const hint = Analysis.explain(App.db, message); if (hint) message += ' ' + hint; }
  const node = el('div', { class: isError ? 'toast error' : 'toast' }, message, button(T('Close'), () => node.remove(), { class: 'plain' }));
  const box = $('#toasts');
  while (box.children.length > 1) box.firstChild.remove();      // at most two at a time
  box.append(node);
  setTimeout(() => node.remove(), isError ? 9000 : 3500);
}

/** Runs fn and shows its error, if any. Returns true when it worked. */
function attempt(fn) {
  try { fn(); return true; } catch (e) { toast(e.message || String(e), true); return false; }
}

/**
 * Shows a dialog. onOk may throw: the message is then shown inside the dialog, which stays open.
 * Resolves to true after OK, to false after Cancel.
 */
function dialog(title, body, { ok = 'OK', onOk = () => {}, danger = false, wide = false } = {}) {
  return new Promise(resolve => {
    let result = false;
    const error = el('p', { class: 'dialog-error', role: 'alert' });
    const form = el('form', {
      method: 'dialog',
      onsubmit: async e => {
        e.preventDefault();
        try { await onOk(); result = true; node.close(); }
        catch (x) { error.textContent = [x.message, App.db && Analysis.explain(App.db, x.message)].filter(Boolean).join(' '); }
      }
    }, el('h2', {}, title), el('div', { class: 'dialog-body' }, body), error,
      el('div', { class: 'dialog-buttons' }, button(T('Cancel'), () => node.close()),
        el('button', { type: 'submit', class: danger ? 'danger' : 'primary' }, ok)));
    const node = el('dialog', { class: wide ? 'wide' : '', onclose: () => { node.remove(); resolve(result); } }, form);
    document.body.append(node);
    node.showModal();
  });
}
const confirmDialog = (title, text, ok, danger = true) => dialog(title, el('p', {}, text), { ok, danger });

/** A button that opens a list of actions: items = [[label, action], ...], null draws a line between groups */
function menu(label, items) {
  const list = el('div', { class: 'menu-list', role: 'menu', hidden: true },
    items.map(item => { if (!item) return el('hr'); const [text, action] = item; return button(text, () => { close(); action(); }, { role: 'menuitem' }); }));
  const close = () => { list.hidden = true; opener.setAttribute('aria-expanded', 'false'); };
  const opener = button(label, () => {
    const open = list.hidden;
    document.querySelectorAll('.menu-list').forEach(m => { m.hidden = true; });
    list.hidden = !open;
    list.classList.remove('flip');
    list.classList.toggle('flip', open && list.getBoundingClientRect().right > document.documentElement.clientWidth);      // no room to the right
    opener.setAttribute('aria-expanded', String(open));
    if (open) list.firstChild.focus();
  }, { 'aria-haspopup': 'menu', 'aria-expanded': 'false', class: 'menu-button' });
  const node = el('div', { class: 'menu' }, opener, list);
  node.addEventListener('focusout', e => { if (!node.contains(e.relatedTarget)) close(); });
  node.addEventListener('keydown', e => { if (e.key === 'Escape') { close(); opener.focus(); } });
  return node;
}

/** "1 - 200 of 420" with buttons. go(newOffset) loads another page. */
function pager(offset, size, total, go) {
  const last = Math.max(0, Math.floor((total - 1) / size) * size);
  const b = (label, name, target, disabled) => button(label, () => go(target), { disabled, 'aria-label': name, title: name });
  return el('div', { class: 'pager' },
    b('«', T('First page'), 0, offset === 0), b('‹', T('Previous page'), Math.max(0, offset - size), offset === 0),
    el('span', {}, total ? T`${(offset + 1).toLocaleString('en')}–${Math.min(offset + size, total).toLocaleString('en')} of ${total.toLocaleString('en')}` : T('0 rows')),
    b('›', T('Next page'), offset + size, offset + size >= total), b('»', T('Last page'), last, offset + size >= total));
}

/** SQL with colored tokens, as a list of nodes. */
/** Search and replace fields, used by the data grid and by the SQL editor. */
class FindBar {
  /** find(regex, backwards), replace(regex, text), replaceAll(regex, text) */
  constructor({ find, replace, replaceAll, close }) {
    this.text = el('input', { type: 'text', placeholder: T('Find'), 'aria-label': T('Find'), onkeydown: e => {
      if (e.key === 'Enter' || e.key === 'F3') { e.preventDefault(); this.go(find, e.shiftKey); }
      if (e.key === 'Escape') this.hide(close);
    } });
    this.other = el('input', { type: 'text', placeholder: T('Replace with'), 'aria-label': T('Replace with') });
    this.case = check(T('Match case'), false); this.whole = check(T('Whole'), false); this.regex = check(T('Regex'), false);
    this.node = el('div', { class: 'find-bar', hidden: true }, this.text, button(T('Previous'), () => this.go(find, true)), button(T('Next'), () => this.go(find, false)),
      this.case.node, this.whole.node, this.regex.node, this.other, button(T('Replace'), () => this.go(replace, this.other.value)), button(T('Replace all'), () => this.go(replaceAll, this.other.value)),
      button(T('Close'), () => this.hide(close), { class: 'plain' }));
    this.wholeCell = false;                       // the grid compares whole cells, the editor whole words
  }
  get pattern() {
    let source = this.regex.input.checked ? this.text.value : this.text.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (this.whole.input.checked) source = this.wholeCell ? `^(?:${source})$` : `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
    return new RegExp(source, 'gu' + (this.case.input.checked ? '' : 'i'));
  }
  go(action, argument) { if (this.text.value) attempt(() => action(this.pattern, argument)); }
  show() { this.node.hidden = false; this.text.focus(); this.text.select(); }
  hide(close) { this.node.hidden = true; close?.(); }
}
/** The text to insert: plain, or with $1 in regular expression mode. */
const replaceText = (value, pattern, bar, text) => value.replace(pattern, bar.regex.input.checked ? text : () => text);

/** Prints one part of the page. */
function printNode(title, ...nodes) {
  const area = el('div', { id: 'print' }, el('h1', {}, title), nodes);
  document.body.append(area);
  document.body.classList.add('printing');
  const done = () => { area.remove(); document.body.classList.remove('printing'); };
  addEventListener('afterprint', done, { once: true });
  print();
}
const plainTable = (columns, rows) => el('table', { class: 'plain-table' }, el('thead', {}, el('tr', {}, columns.map(c => el('th', { scope: 'col' }, c)))),
  el('tbody', {}, rows.map(r => el('tr', {}, r.map(v => el('td', {}, v instanceof Node ? v : v instanceof Uint8Array ? T`BLOB, ${v.length} bytes` : v === undefined ? '' : Database.text(v)))))));

async function copyText(text, message = T('Copied.')) {
  try { await navigator.clipboard.writeText(text); toast(message); } catch { toast(T('The browser did not allow copying.'), true); }
}

const highlight = sql => SqlText.tokenize(sql).map(t => ['space', 'other', 'word'].includes(t.kind) ? t.text : el('span', { class: 'tok-' + t.kind }, t.text));
const sqlBlock = sql => el('pre', { class: 'sql' }, highlight(sql));
