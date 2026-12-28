/* runner.js - runs a SELECT in a second thread, on a copy of the database, so that it can be stopped.
   Used when nothing is pending; otherwise the query runs in the page itself. */
const Runner = {
  worker: null, sent: null, busy: false,

  canRun({ sql, keyword }, db) {
    if (!['SELECT', 'WITH', 'VALUES'].includes(keyword) || db.pending || db.attached.length || db.readOnly || !window.Worker) return false;
    const words = SqlText.tokenize(sql).filter(t => t.kind === 'keyword' || t.kind === 'word').map(t => t.text.toUpperCase());
    return !words.some(w => ['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'CHANGES', 'TOTAL_CHANGES', 'LAST_INSERT_ROWID'].includes(w)) && !db.value('SELECT count(*) FROM sqlite_temp_master');
  },

  /** The program of the second thread. The library is passed as text, because a page opened from disk may not load files. */
  code: () => `var initSqlJsPromise, initSqlJs = ${initSqlJs.toString()};
    const Fold = { ${Database.fold.toString()} };
    let lib, db;
    onmessage = async ({ data: m }) => {
      try {
        lib ||= await initSqlJs({ useOldExtensionFunctions: false });
        if (m.bytes) {
          db?.close(); db = new lib.Database(m.bytes);
          db.create_function('regexp', (p, t) => t !== null && new RegExp(p, 'u').test(String(t)) ? 1 : 0);
          db.create_function('fold', v => v === null || v instanceof Uint8Array ? null : Fold.fold(v));
        }
        for (const [name, code] of Object.entries(m.functions)) db.create_function(name, new Function('return (' + code + ')')());
        const t0 = performance.now(), st = db.prepare(m.sql), columns = st.getColumnNames(), rows = [];
        let truncated = false;
        try { while (st.step()) { if (rows.length >= m.limit) { truncated = true; break; } rows.push(st.get(null, { useBigInt: true })); } } finally { st.free(); }
        postMessage({ columns, rows, truncated, ms: performance.now() - t0 });
      } catch (e) { postMessage({ error: e.message }); }
    };`,

  async run(sql, db, limit) {
    if (Runner.busy) throw new Error(T('Another query is still running. Stop it first.'));
    Runner.busy = true;
    try { return await Runner.send(sql, db, limit); } finally { Runner.busy = false; }
  },
  send(sql, db, limit) {
    if (!Runner.worker) {
      const url = URL.createObjectURL(new Blob([Runner.code()], { type: 'text/javascript' }));
      Runner.worker = new Worker(url);
      URL.revokeObjectURL(url);
      Runner.sent = null;
    }
    const bytes = db.toBytes();                     // the same object as last time if nothing was written since
    return new Promise((resolve, reject) => {
      Runner.reject = reject;
      Runner.worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve({ ...data, affected: 0, changed: false });
      Runner.worker.onerror = e => { Runner.worker = null; reject(Object.assign(new Error(e.message || T('The second thread could not start.')), { noWorker: true })); };
      Runner.worker.postMessage({ sql, limit, functions: db.functions, bytes: Runner.sent === bytes ? null : bytes });
      Runner.sent = bytes;
    });
  },

  stop() {
    Runner.worker?.terminate();
    Runner.worker = null;
    Runner.reject?.(Object.assign(new Error(T('Stopped.')), { stopped: true }));
  }
};
