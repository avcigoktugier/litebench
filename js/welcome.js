/* welcome.js - the first visit: a dialog that says what LiteBench is, and a tour over the real screen. Only place() works without a screen. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
const Welcome = {
  KEY: 'litebench-welcome',

  // ---------------------------------------------------------------- welcome dialog

  /**
   * The one call at the end of App.start. restored: the last session was brought back, so this is not a first visit.
   * Browsers driven by a program (navigator.webdriver) are left alone: a modal dialog would block every script that does not know it.
   */
  maybeShow(restored = false) {
    let seen = false;
    if (navigator.webdriver) return;
    try { seen = !!localStorage.getItem(Welcome.KEY); localStorage.setItem(Welcome.KEY, 'seen'); } catch { /* storage is blocked: every visit is the first */ }
    if (!seen && !restored) Welcome.dialog();
  },

  /** Not dialog() from ui.js: here every choice is an answer, there is nothing to confirm. */
  dialog() {
    if ($('dialog[open]')) return;
    const choice = (title, text, action) => el('button', { type: 'button', onclick: () => { node.close(); action(); } }, el('strong', {}, title), el('span', {}, text));
    const node = el('dialog', { class: 'welcome', 'aria-labelledby': 'welcomeTitle', 'aria-describedby': 'welcomeText', onclose: () => node.remove(), ondrop: () => node.close() },
      el('h2', { id: 'welcomeTitle' }, T('Welcome to LiteBench')),
      el('p', { id: 'welcomeText' }, T`LiteBench shows, edits and queries SQLite databases ${window.desktop ? T('on your computer') : T('in your browser')}. Your data never leaves this computer.`),
      el('div', { class: 'welcome-choices' },
        choice(T('Open my own database'), T('Choose an SQLite file from this computer.'), () => App.openDialog()),
        choice(T('Explore the sample library'), T('Books, members and loans, all invented. Change anything you like.'), () => Welcome.explore()),
        choice(T('Practise SQL'), T('Short exercises, from the first SELECT on, checked automatically.'), () => { App.show(Tools); Tools.open('practice'); })),
      el('p', { class: 'hint' }, T('You can also drop a file anywhere on this window. To see this again, choose Welcome in the Database menu.')),
      el('div', { class: 'dialog-buttons' }, button(T('Take the tour'), () => { node.close(); Welcome.tour(); }), button(T('Close'), () => node.close()),
        ...Lang.LIST.filter(([id]) => id !== Lang.current).map(([id, name]) => button(name, () => { node.close(); Prefs.setLanguage(id); }, { class: 'plain language', lang: id }))));
    document.body.append(node);
    node.showModal();
  },

  /** The sample is already open on a first visit. Later another file may be open, which must not be lost without a question. */
  async explore() {
    if ((App.db.name !== Sample.name || Files.handle) && !await App.replace(App.sample)) return;
    Welcome.offer();
  },

  /** An offer that can be ignored: it stays in the corner, without blocking the page, until it is answered. */
  offer() {
    const go = button(T('Take the tour'), () => Welcome.tour());
    $('#toasts').replaceChildren(el('div', { class: 'toast tour-offer' }, el('span', {}, T`New here? A tour in ${Welcome.STEPS.length} short steps.`), go, button(T('No thanks'), e => e.target.parentNode.remove(), { class: 'plain' })));
    go.focus({ preventScroll: true });
  },

  // ---------------------------------------------------------------- tour

  /** target: what is highlighted, the first selector that is visible. view: the tab that must be open, otherwise the one the tour started from. */
  STEPS: [
    { target: ['#toolbar'], title: T('Files and changes'), text: T('Open, import and export files here. Your changes wait until you press Write Changes. Until then, Undo and Revert Changes take them back.') },
    { target: ['#tabs'], title: T('The tabs'), text: T('Each tab is another way to look at the same database: its structure, its rows, your own SQL, a diagram. Alt+1 to Alt+6 switch between them.') },
    { target: ['#view .grid-wrap', '#view'], view: () => Browse, title: T('The work area'), text: T('The open tab fills this area. In Browse Data, double-click a cell to change it, or type under a column title to filter.') },
    { target: ['#dock'], view: () => Browse, title: T('The side panel'), text: T('Edit Cell shows the full value of the cell you select. The other tabs draw a chart, log the SQL, list the schema and show the history of your changes.') },
    { target: ['#status'], view: () => Browse, title: T('The status line'), text: T('The first words tell you whether changes are waiting to be written. After them come the number of tables and a few facts about the database.') },
    { target: ['#view .tool-list'], view: () => Tools, title: T('Tools and help'), text: T('Tools can review your changes, search every table, check data quality and teach you SQL. Keyboard shortcuts and this tour are in the Database menu.') }
  ],

  /** A full-size modal dialog holds the dimming and the card, so the page behind it cannot be clicked, and focus and Escape are handled by the browser. */
  tour() {
    if ($('dialog[open]')) return;
    const steps = Welcome.STEPS, start = App.tab, scroll = scrollY;
    let at = 0;
    const title = el('h2', { id: 'tourTitle' }), text = el('p', { id: 'tourText' }), count = el('small', {});
    const back = button(T('Back'), () => go(at - 1), { title: T('Left arrow') }), next = button(T('Next'), () => go(at + 1), { class: 'primary', title: T('Right arrow or Enter') }), skip = button(T('Skip tour'), () => node.close(), { class: 'plain', title: T('Escape') });
    const hole = el('div', { class: 'tour-hole' });
    const card = el('div', { class: 'tour-card' }, el('div', { class: 'tour-text', 'aria-live': 'polite', 'aria-atomic': 'true' }, count, title, text), el('div', { class: 'row' }, skip, back, next));
    const target = () => steps[at].target.map($).find(n => n?.getClientRects().length);
    const put = (n, r) => Object.assign(n.style, { left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px' });
    const place = () => {
      const size = { width: innerWidth, height: innerHeight }, { width, height } = card.getBoundingClientRect(), r = target().getBoundingClientRect();
      const p = Welcome.place(r, { width, height }, size);
      put(hole, p.hole);
      card.style.left = p.card.x + 'px'; card.style.top = p.card.y + 'px';
    };
    /** On a phone the page is longer than the screen: bring the area into view first, with room for the card. */
    const reveal = () => {
      const r = target().getBoundingClientRect(), top = r.top + scrollY;
      scrollTo({ top: top + r.height + card.offsetHeight + 40 <= innerHeight ? 0 : top - 16, behavior: 'instant' });
      place();
    };
    const go = n => {
      if (n < 0) return;
      if (n >= steps.length) { node.close(); return; }
      at = n;
      const view = steps[at].view?.() || start;
      if (App.tab !== view) App.show(view);
      count.textContent = T`Step ${at + 1} of ${steps.length}`; title.textContent = steps[at].title; text.textContent = steps[at].text;
      back.disabled = at === 0; skip.hidden = at === steps.length - 1; next.textContent = at === steps.length - 1 ? T('Done') : T('Next');
      reveal();
      if (!card.contains(document.activeElement) || document.activeElement.disabled || document.activeElement.hidden) next.focus();
    };
    const node = el('dialog', { class: 'tour', 'aria-labelledby': 'tourTitle', 'aria-describedby': 'tourText',
      onkeydown: e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === 'ArrowRight' || (e.key === 'Enter' && e.target.tagName !== 'BUTTON')) { e.preventDefault(); go(at + 1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); go(at - 1); }
      },
      onclose: () => {
        removeEventListener('resize', reveal); removeEventListener('scroll', place);
        node.remove(); document.documentElement.classList.remove('touring');
        if (App.tab !== start) App.show(start);
        scrollTo({ top: scroll, behavior: 'instant' });
        if (document.activeElement === document.body) $('#toolbar .menu-button').focus({ preventScroll: true });
      } }, hole, card);
    $('.tour-offer')?.remove();
    document.body.append(node);
    document.documentElement.classList.add('touring');
    node.showModal();
    addEventListener('resize', reveal); addEventListener('scroll', place);
    go(0); next.focus();
  },

  /**
   * Where the highlight and the card go. target {x, y, width, height}, card and screen {width, height}, all in pixels of the screen.
   * The card goes below, above, right or left of the target, wherever it fits first. If it fits nowhere it takes a strip of the screen
   * and the highlight is cut to the rest of the target, so the two never overlap.
   */
  place(target, card, screen, { gap = 12, margin = 8, around = 3 } = {}) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
    const x1 = clamp(target.x - around, 0, screen.width), y1 = clamp(target.y - around, 0, screen.height);
    const x2 = clamp(target.x + target.width + around, x1, screen.width), y2 = clamp(target.y + target.height + around, y1, screen.height);
    const right = screen.width - margin - card.width, bottom = screen.height - margin - card.height;       // the last places where the card is still on the screen
    const x = clamp(x1, margin, Math.max(margin, right)), y = clamp(y1, margin, Math.max(margin, bottom));
    const hole = (a, b, c, d) => ({ x: a, y: b, width: Math.max(0, c - a), height: Math.max(0, d - b) }), whole = hole(x1, y1, x2, y2);
    if (y2 + gap <= bottom) return { hole: whole, card: { x, y: y2 + gap } };
    if (y1 - gap - card.height >= margin) return { hole: whole, card: { x, y: y1 - gap - card.height } };
    if (x2 + gap <= right) return { hole: whole, card: { x: x2 + gap, y } };
    if (x1 - gap - card.width >= margin) return { hole: whole, card: { x: x1 - gap - card.width, y } };
    const cut = [
      { hole: hole(x1, y1, x2, Math.min(y2, bottom - gap)), card: { x, y: bottom } },
      { hole: hole(x1, Math.max(y1, margin + card.height + gap), x2, y2), card: { x, y: margin } },
      { hole: hole(x1, y1, Math.min(x2, right - gap), y2), card: { x: right, y } },
      { hole: hole(Math.max(x1, margin + card.width + gap), y1, x2, y2), card: { x: margin, y } }
    ];
    return cut.reduce((best, c) => c.hole.width * c.hole.height > best.hole.width * best.hole.height ? c : best);
  }
};
if (typeof module !== 'undefined') module.exports = Welcome;
