/* look.js - two switches in the header: light or dark, and the side panel on or off. */
const Look = {
  /** What is on the screen now, also when the theme follows the system. */
  get dark() { return Prefs.theme ? Prefs.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; },

  start() {
    Look.themeButton = button('', () => { Prefs.theme = Look.dark ? 'light' : 'dark'; Prefs.save(); Look.update(); }, { id: 'themeButton', class: 'icon group' });
    Look.panelButton = button('', () => Look.setPanel(document.body.classList.contains('no-panel')), { id: 'panelButton', class: 'icon', 'aria-label': T('Side panel'), title: T('Show or hide the side panel') });
    $('#toolbar').append(Look.themeButton, Look.panelButton);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', Look.update);
    let open = true;
    try { open = localStorage.getItem('litebench-panel') !== 'off'; } catch { /* storage is blocked */ }
    Look.setPanel(open);
    Look.update();
  },
  /** The button names what a click does. Preferences can also change the theme, or let it follow the system again. */
  update() {
    if (!Look.themeButton) return;
    const label = Look.dark ? T('Light mode') : T('Dark mode');
    Look.themeButton.setAttribute('aria-label', label); Look.themeButton.title = label;
    Look.themeButton.classList.toggle('is-dark', Look.dark);
  },
  setPanel(open) {
    document.body.classList.toggle('no-panel', !open);
    Look.panelButton.setAttribute('aria-pressed', String(open));
    try { localStorage.setItem('litebench-panel', open ? 'on' : 'off'); } catch { /* for this visit only */ }
  }
};
