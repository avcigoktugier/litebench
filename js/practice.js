/* practice.js - SQL exercises that are checked automatically. Works on its own copies of the sample database, no DOM. */
if (typeof require !== 'undefined') globalThis.T ??= require('./i18n.js').T;
if (typeof require !== 'undefined') { globalThis.SqlText = require('./sqltext.js'); globalThis.Database = require('./database.js'); globalThis.Sample = require('./sample.js'); }

const Practice = {
  /**
   * task: what to find. columns: what the answer shows, in this order. solution: one right answer, others are accepted too.
   * ordered: number of the column that the rows must be sorted by. change: the answer changes rows instead of showing them.
   */
  EXERCISES: [
    { id: 'all-books', level: T('Basics'), title: T('All books'), task: T('List every book.'), columns: ['title', 'year'],
      hint: 'SELECT names the columns, FROM names the table.', solution: 'SELECT title, year FROM books' },
    { id: 'old-novels', level: T('Basics'), title: T('Old novels'), task: T('Which books have the genre Novel and are from before 1950?'), columns: ['title', 'year'],
      hint: T('Two conditions in WHERE are joined with AND. Text stands in single quotes.'), solution: "SELECT title, year FROM books WHERE genre = 'Novel' AND year < 1950" },
    { id: 'oldest', level: T('Basics'), title: T('The five oldest'), task: T('Show the five oldest books, the oldest first.'), columns: ['title', 'year'], ordered: 1,
      hint: 'ORDER BY sorts, LIMIT keeps only the first rows.', solution: 'SELECT title, year FROM books ORDER BY year LIMIT 5' },
    { id: 'no-phone', level: T('Basics'), title: T('No phone number'), task: T('Which members have no phone number?'), columns: ['name'],
      hint: T('An empty value is NULL. "= NULL" is never true, there is a special way to ask for it.'), solution: 'SELECT name FROM members WHERE phone IS NULL' },
    { id: 'countries', level: T('Basics'), title: T('Countries'), task: T('Which countries do the authors come from? Show each country once.'), columns: ['country'],
      hint: 'DISTINCT removes repeated rows.', solution: 'SELECT DISTINCT country FROM authors' },
    { id: 'the-titles', level: T('Basics'), title: T('Titles with "The"'), task: T('Find the books whose title starts with the word The.'), columns: ['title'],
      hint: "LIKE compares with a pattern, % stands for any text. The word ends with a space.", solution: "SELECT title FROM books WHERE title LIKE 'The %'" },

    { id: 'count-loans', level: T('Counting'), title: T('Open loans'), task: T('How many loans have not been returned yet? The answer is one number.'), columns: ['number of loans'],
      hint: 'count(*) counts rows. A loan that is still open has no returned_on.', solution: 'SELECT count(*) FROM loans WHERE returned_on IS NULL' },
    { id: 'departments', level: T('Counting'), title: T('Members per department'), task: T('How many members does each department have?'), columns: ['department', 'number of members'],
      hint: 'GROUP BY makes one row per department.', solution: 'SELECT department, count(*) FROM members GROUP BY department' },
    { id: 'big-departments', level: T('Counting'), title: T('Large departments'), task: T('Which departments have more than 10 members?'), columns: ['department', 'number of members'],
      hint: 'WHERE looks at rows before they are counted. HAVING looks at the groups afterwards.', solution: 'SELECT department, count(*) FROM members GROUP BY department HAVING count(*) > 10' },
    { id: 'fines', level: T('Counting'), title: T('Fines per month'), task: T('How much was charged in fines for the loans of each month? Write the month like 2026-03, and use the day of lending.'), columns: ['month', 'sum of the fines'],
      hint: 'substr(loaned_on, 1, 7) cuts the month out of a date.', solution: 'SELECT substr(loaned_on, 1, 7) AS month, sum(fine) FROM loans GROUP BY month' },

    { id: 'book-authors', level: T('Joining tables'), title: T('Books and authors'), task: T('List every book with the name of its author.'), columns: ['title', 'name of the author'],
      hint: 'JOIN authors ON ... connects books.author_id with authors.id.', solution: 'SELECT b.title, a.name FROM books b JOIN authors a ON a.id = b.author_id' },
    { id: 'who-has', level: T('Joining tables'), title: T('Who has which book?'), task: T('For every loan that has not been returned: which book is it, and which member has it?'), columns: ['title', 'name of the member'],
      hint: T('Start with loans and join two tables, books and members.'), solution: 'SELECT b.title, m.name FROM loans l JOIN books b ON b.id = l.book_id JOIN members m ON m.id = l.member_id WHERE l.returned_on IS NULL' },
    { id: 'never-lent', level: T('Joining tables'), title: T('Never borrowed'), task: T('Which books have never been borrowed?'), columns: ['title'],
      hint: 'LEFT JOIN keeps books without a loan, the columns of loans are then NULL. NOT IN or NOT EXISTS work too.', solution: 'SELECT b.title FROM books b LEFT JOIN loans l ON l.book_id = b.id WHERE l.id IS NULL' },
    { id: 'top-member', level: T('Joining tables'), title: T('The busiest reader'), task: T('Which member has borrowed the most books, and how many?'), columns: ['name', 'number of loans'],
      hint: T('Group by the id of the member, because two members may have the same name. Then sort and keep one row.'), solution: 'SELECT m.name, count(*) FROM members m JOIN loans l ON l.member_id = m.id GROUP BY m.id ORDER BY count(*) DESC LIMIT 1' },

    { id: 'above-average', level: T('Queries in queries'), title: T('More copies than average'), task: T('Which books have more copies than the average book?'), columns: ['title', 'copies'],
      hint: 'A SELECT in parentheses can stand where a number is expected.', solution: 'SELECT title, copies FROM books WHERE copies > (SELECT avg(copies) FROM books)' },
    { id: 'newest-genre', level: T('Queries in queries'), title: T('Newest of each genre'), task: T('Show the newest book of each genre.'), columns: ['genre', 'title', 'year'],
      hint: T('Compare the year of a book with the largest year of the same genre, found by an inner SELECT.'), solution: 'SELECT genre, title, year FROM books b WHERE year = (SELECT max(year) FROM books WHERE genre = b.genre)' },
    { id: 'running-total', level: T('Queries in queries'), title: T('Running total'), task: T('For each month, show the number of loans and the number of all loans up to and including that month, the first month first.'), columns: ['month', 'loans in the month', 'loans so far'], ordered: 0,
      hint: T('Count per month in an inner query. Then sum(...) OVER (ORDER BY month) adds the rows up.'), solution: 'SELECT month, n, sum(n) OVER (ORDER BY month) FROM (SELECT substr(loaned_on, 1, 7) AS month, count(*) AS n FROM loans GROUP BY month) ORDER BY month' },

    { id: 'add-author', level: T('Changing data'), title: T('A new author'), task: T('Add the author Elif Şafak from Türkiye, born in 1971.'), change: true,
      hint: 'INSERT INTO table (columns) VALUES (values). SQLite chooses the id when you leave it out.', solution: "INSERT INTO authors (name, country, born) VALUES ('Elif Şafak', 'Türkiye', 1971)" },
    { id: 'more-copies', level: T('Changing data'), title: T('More satire'), task: T('The library buys one more copy of every book with the genre Satire. Update the number of copies.'), change: true,
      hint: T('In UPDATE ... SET, the new value can be calculated from the old one.'), solution: "UPDATE books SET copies = copies + 1 WHERE genre = 'Satire'" },
    { id: 'delete-loans', level: T('Changing data'), title: T('Clean up'), task: T('Delete the loans that were lent before 1 February 2026 and have been returned.'), change: true,
      hint: T('Dates written as 2026-02-01 can be compared with <. Without WHERE, DELETE removes everything.'), solution: "DELETE FROM loans WHERE loaned_on < '2026-02-01' AND returned_on IS NOT NULL" }
  ],

  /** The columns that matter for the exercises. */
  TABLES: { authors: 'id, name, country, born', books: 'id, title, author_id, year, genre, copies', members: 'id, name, department, phone, joined', loans: 'id, book_id, member_id, loaned_on, returned_on, fine' },

  /** The same tables with other rows. An answer that only fits the rows on the screen fails here. */
  OTHER_ROWS: `
    INSERT INTO authors (id, name, country, born) VALUES (40, 'Halide Edib Adıvar', 'Türkiye', 1884), (41, 'Knut Hamsun', 'Norway', 1859);
    INSERT INTO books (id, title, author_id, year, genre, copies) VALUES (50, 'Sinekli Bakkal', 40, 1936, 'Novel', 9), (51, 'The Wanderer', 41, 1790, 'Travel', 7), (52, 'Theory of Rain', 41, 2011, 'Satire', 1);
    INSERT INTO members (id, name, department, phone) VALUES (90, 'Nil Ay', 'Architecture', NULL), (91, 'Ege Ay', 'Architecture', NULL), (92, 'Su Ay', 'Architecture', '1'), (93, 'Can Ay', 'Architecture', '2'), (94, 'Ali Ay', 'Physics', '3');
    DELETE FROM loans WHERE id % 3 = 0 OR book_id = 5 OR member_id = 49;
    UPDATE loans SET returned_on = NULL WHERE id % 10 = 1;
    INSERT INTO loans (book_id, member_id, loaned_on, returned_on, fine) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30)
      SELECT 1 + i % 4, 90, '2025-11-0' || (1 + i % 9), iif(i % 2, '2025-12-01', NULL), i FROM n;`,

  /** The two databases that answers are tried on. */
  databases(SQL) {
    return ['', Practice.OTHER_ROWS].map(more => {
      const db = new Database(SQL, null, Sample.name);
      db.importSql(Sample.sql + more);
      db.commit();
      return db;
    });
  },

  /** All rows that an answer may change. The id of an author is left out, because everybody may choose it. */
  state: db => ['SELECT name, country, born FROM authors', 'SELECT * FROM books', 'SELECT * FROM members', 'SELECT * FROM loans'].map(q => db.query(q, [], { log: false }).rows),

  /** A row as text: 3 and 3.0 are the same, and so are sums that differ only in the last digits. */
  key: row => JSON.stringify(row.map(v => typeof v === 'bigint' ? 'n' + v : typeof v === 'number' ? 'n' + +v.toFixed(6) : v instanceof Uint8Array ? ['blob', ...v] : v)),

  /** Compares two lists of rows. Returns '' or what is wrong. */
  difference(got, want, ordered) {
    const a = got.map(Practice.key), b = want.map(Practice.key), rows = n => `${n} ${n === 1 ? T('row') : T('rows')}`;
    if (a.length !== b.length) return T`Your answer has ${rows(a.length)}, but it should have ${b.length}.`;
    const left = new Map();
    b.forEach(k => left.set(k, (left.get(k) || 0) + 1));
    const wrong = a.filter(k => { const n = left.get(k) || 0; left.set(k, n - 1); return n < 1; }).length;
    if (wrong) {
      const sorted = list => list.map(r => Practice.key(r.map(v => Practice.key([v])).sort())).sort().join();
      return sorted(got) === sorted(want) ? T('The values are right, but the columns are in another order.') : T`The number of rows is right, but ${rows(wrong)} should be different.`;
    }
    return ordered && a.some((k, i) => k !== b[i]) ? T('The rows are right, but they are not sorted as asked.') : '';
  },

  /**
   * Checks an answer. run(statement, db) executes one SELECT; the page uses a second thread for it, so that it can be stopped.
   * An exercise of a teacher's set (practiceset.js) brings its own state(db), tables and answer(db, run).
   * Resolves to {ok, message, result, expected}. Throws when SQLite reports an error. The databases stay as they were.
   */
  async check(databases, exercise, text, run = (s, db) => db.execute(s)) {
    const list = SqlText.splitStatements(text), { change, state = Practice.state } = exercise;
    if (!list.length) return { ok: false, message: T('Write an answer first.') };
    if (!change && list.length > 1) return { ok: false, message: T('Write one statement only.') };
    const allowed = change ? ['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH'] : ['SELECT', 'WITH', 'VALUES'], odd = list.find(s => !allowed.includes(s.keyword));
    if (odd) return { ok: false, message: change ? T('Change the rows with INSERT, UPDATE or DELETE.') : T('This exercise asks for a SELECT.') };
    let first;
    for (const [n, db] of databases.entries()) {
      let result = null, got, want;
      try {
        if (change) {
          list.forEach(s => db.execute(s)); got = state(db); db.revert();
          db.execute(SqlText.splitStatements(exercise.solution)[0]); want = state(db);
        } else {
          result = await run(list[0], db);
          if (db.pending) return { ok: false, message: T('This exercise asks for a SELECT.') };
          got = result.rows; want = exercise.answer ? await exercise.answer(db, run) : db.query(exercise.solution, [], { log: false }).rows;
        }
      } finally { db.revert(); }
      first ||= { result, expected: change ? null : want };
      let message = '';
      if (change) {
        const names = exercise.tables || ['authors', 'books', 'members', 'loans'], i = got.findIndex((rows, k) => Practice.difference(rows, want[k]));
        if (i >= 0) message = got[i].length === want[i].length ? T`The table ${names[i]} does not have the right content afterwards.` : T`Afterwards ${names[i]} has ${got[i].length} rows, but it should have ${want[i].length}.`;
      } else if (result.columns.length !== exercise.columns.length) message = T`Your answer has ${result.columns.length} ${result.columns.length === 1 ? T('column') : T('columns')}, but it should have ${exercise.columns.length}: ${exercise.columns.join(', ')}.`;
      else message = Practice.difference(got, want, exercise.ordered !== undefined);
      if (message) return { ok: false, message: n ? T('This fits the rows you see, but it goes wrong when the tables have other rows. Look for a value you wrote by hand, or a condition that is not exact.') : message, ...first };
    }
    return { ok: true, message: T('Right!'), ...first };
  }
};
if (typeof module !== 'undefined') module.exports = Practice;
