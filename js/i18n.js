/* i18n.js - the language of the program. Every text that people read is written in English in the code and passes through T:
     T('Open')                    looks the text up in the dictionary (tr.js), or gives back the English text
     T`${n} rows`                 the dictionary has '{0} rows', and the values are put in afterwards
   Names and values from a database never pass through T, so data is never translated. */
const Lang = {
  LIST: [['en', 'English'], ['tr', 'Türkçe']],
  current: 'en', words: null,

  /** Chosen before all other files run, because their texts are looked up while they load. */
  start() {
    let language = 'en';
    try { language = JSON.parse(localStorage.getItem('litebench'))?.language || 'en'; } catch { /* storage is blocked or empty */ }
    if (language === 'tr') Lang.use('tr', Turkish);
  },
  use(language, words) {
    Lang.current = language; Lang.words = words;
    if (typeof document !== 'undefined') document.documentElement.lang = language;
  },
  T(text, ...values) {
    const key = Array.isArray(text) ? text.reduce((all, part, i) => `${all}{${i - 1}}${part}`) : text;
    const found = Lang.words && Object.hasOwn(Lang.words, key) ? Lang.words[key] : key;
    return values.length ? found.replace(/\{(\d+)\}/g, (_, i) => values[i]) : found;
  }
};
const { T } = Lang;
if (typeof localStorage !== 'undefined' && typeof document !== 'undefined') Lang.start();
if (typeof module !== 'undefined') module.exports = Lang;
