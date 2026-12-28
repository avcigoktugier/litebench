/* smoke.js - starts the real desktop program and checks what only it can do. Run with:  npm test
   It uses its own empty profile folder, so it never touches the user's saved session or recent files. */
const { app } = require('electron');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'litebench-smoke-'));
app.setPath('userData', path.join(tmp, 'profile'));
const main = require('./main.js');

const steps = [];
const ok = (name, condition, detail = '') => { steps.push([name, !!condition]); console.log(condition ? '  ok    ' : '  FAIL  ', name, condition ? '' : detail); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

main.started.then(async win => {
  const js = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  const until = async (code, what) => { for (let i = 0; i < 100; i++) { if (await js(`return ${code}`)) return true; await sleep(100); } throw new Error('Timed out: ' + what); };
  try {
    await until("typeof App !== 'undefined' && !!App.tab", 'the page starts');
    ok('the page starts with the sample', await js('return App.db.name') === 'library.db');
    ok('the page has no access to Node', await js("return typeof require === 'undefined' && typeof process === 'undefined'"));

    for (const width of [1500, 1360, 1200, 1000, 600]) {
      win.setSize(width, 860); await sleep(400);
      const r = await js(`const area = navigator.windowControlsOverlay.getTitlebarAreaRect(), header = document.querySelector('header'), last = Math.max(...[...document.querySelectorAll('#toolbar > *, #fileName, h1')].map(e => e.getBoundingClientRect().right));
        return { shown: navigator.windowControlsOverlay.visible, last, free: area.right, height: header.offsetHeight, drag: getComputedStyle(header).getPropertyValue('app-region'), button: getComputedStyle(header.querySelector('button')).getPropertyValue('app-region') }`);
      ok(`no frame, and nothing lies under the window buttons at ${width} px`, r.shown && r.last <= r.free && (width < 1200 ? r.height >= 50 : r.height === 50) && r.drag === 'drag' && r.button === 'no-drag', JSON.stringify(r));
    }
    win.setSize(1360, 860);

    // A database file on disk, made from the sample.
    const file = path.join(tmp, 'kütüphane.db'), other = path.join(tmp, 'secret.db');
    fs.writeFileSync(file, Buffer.from(await js('return Array.from(App.db.toBytes())')));
    fs.writeFileSync(other, fs.readFileSync(file));

    main.openPath(file);                                             // what a double-click on the file does
    await until("App.db.name === 'kütüphane.db'", 'the file opens');
    ok('a file opened by path is shown', true);
    ok('it has a handle with the path', await js('return Files.handle && Files.handle.path') === file);

    await js("App.db.updateCell(App.db.describe('authors'), [1n], 'name', 'Değişti'); App.changed(true); await App.write();");
    const count = bytes => js(`const d = new Database(App.SQL, new Uint8Array(${JSON.stringify([...bytes])})); try { return String(d.value("SELECT count(*) FROM authors WHERE name = 'Değişti'")); } finally { d.close(); }`);
    ok('Write Changes writes back to that file', await count(fs.readFileSync(file)) === '1');
    ok('no temporary file is left', fs.readdirSync(tmp).filter(f => f.endsWith('.tmp')).length === 0);
    ok('nothing is unsaved afterwards', await js('return !App.dirty'));

    const refused = await js(`try { await window.desktop.read(${JSON.stringify(other)}); return 'read'; } catch (e) { return e.message; }`);
    ok('a file the user did not choose cannot be read', /not chosen/.test(refused), refused);
    const refusedWrite = await js(`try { await window.desktop.write(${JSON.stringify(other)}, new Uint8Array([1])); return 'written'; } catch (e) { return e.message; }`);
    ok('nor written', /not chosen/.test(refusedWrite) && fs.statSync(other).size > 1000, refusedWrite);

    // The other program is played by this test: it changes the file that it is given.
    const { shell } = require('electron');
    let opened = '';
    shell.openPath = async f => { opened = f; fs.writeFileSync(f, 'başka programdan'); return ''; };
    ok('a value opens in another program, and its change comes back', await js("const f = await window.desktop.openCell('value.txt', new TextEncoder().encode('eski')); return new TextDecoder().decode(await window.desktop.readCell(f));") === 'başka programdan' && opened.endsWith('value.txt'), opened);
    const program = await js("try { await window.desktop.openCell('value.exe', new Uint8Array([77, 90])); return 'opened'; } catch (e) { return e.message; }");
    ok('a value that could be a program is not opened', /cannot be opened/.test(program), program);

    ok('the file is in the list of recent files, and can be opened from there',
      await js("const r = await Recent.store('readonly', s => s.getAll()); const h = r.find(x => x.name === 'kütüphane.db')?.handle; return !!h && (await h.getFile()).size > 1000;"));

    await js("App.db.updateCell(App.db.describe('authors'), [2n], 'name', 'Yenilendi'); App.changed(true); await new Promise(r => setTimeout(r, 1500));");
    win.webContents.on('will-prevent-unload', e => e.preventDefault());     // answers "Close anyway" in place of the user
    win.webContents.reloadIgnoringCache();
    await sleep(500); await until("typeof App !== 'undefined' && !!App.tab", 'the page starts again');
    ok('after a restart the session is back with its pending change', await js("return App.db.name + '|' + App.db.pending + '|' + App.db.value('SELECT name FROM authors WHERE id = 2')") === 'kütüphane.db|true|Yenilendi');
  } catch (e) { ok('no error', false, e.stack); }
  const failed = steps.filter(s => !s[1]).length;
  console.log(failed ? `\n${failed} of ${steps.length} desktop steps FAILED` : `\nAll ${steps.length} desktop steps passed`);
  app.on('quit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* the profile is still in use; the system clears the temporary folder */ } });
  app.exit(failed ? 1 : 0);
});
