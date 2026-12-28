/* Run with:  node tests/palette.test.js      Matching and ranking of the command palette (no browser needed). */
const assert = require('node:assert/strict');
const Palette = require('../js/palette.js');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const item = (group, label, name) => ({ key: [group, label].filter(Boolean).join(' › '), group, label, name });
const table = name => [item('Table', `Browse ${name}`, name), item('Table', `Structure of ${name}`, name)];
const items = [item('Database', 'Save As'), item('Database', 'Keyboard shortcuts'), item('', 'Write Changes'), item('Import', 'CSV, Excel or JSON file'), item('Export', 'Tables as CSV'), item('Export', 'Tables as Excel'),
  item('Tab', 'Browse Data'), item('Diagram', 'Save as SVG'), item('Browse Data › Save', 'Rows as CSV'), item('Tools', 'Query builder'), item('SQL practice › Counting', 'Members per department'), item('SQL practice › Basics', 'Countries'),
  ...table('members'), ...table('Yaşar'), ...table('IŞIK'), ...table('loan_items'), ...table('main2.şehir')];
const find = (query, recent) => Palette.search(items, query, recent).map(i => i.key);

test('words match in any order, in the group or in the label', () => {
  assert.equal(find('csv exp')[0], 'Export › Tables as CSV'); assert.equal(find('exp csv')[0], 'Export › Tables as CSV');
  assert.deepEqual(find('Export › Tables as CSV'), ['Export › Tables as CSV']);
  assert.deepEqual(find('csv diagram'), []);
});
test('capitals and Turkish letters do not matter', () => {
  for (const q of ['yasar', 'YAŞAR', 'Yaşar']) assert.equal(find(q)[0], 'Table › Browse Yaşar', q);
  for (const q of ['isik', 'ışık', 'İŞİK']) assert.equal(find(q)[0], 'Table › Browse IŞIK', q);
  assert.equal(find('sehir')[0], 'Table › Browse main2.şehir');
});
test('the start of a word comes before the middle', () => {
  const list = [item('', 'Reexport'), item('', 'Quick export'), item('', 'Export all')];
  assert.deepEqual(Palette.search(list, 'export').map(i => i.label), ['Export all', 'Quick export', 'Reexport']);
  assert.equal(find('items')[0], 'Table › Browse loan_items');
});
test('a table comes before other texts that start with its name', () => {
  assert.deepEqual(find('members').slice(0, 2), ['Table › Browse members', 'Table › Structure of members']);
  assert.equal(find('struct memb')[0], 'Table › Structure of members');
});
test('the whole label comes first', () => assert.deepEqual(find('save as').slice(0, 2), ['Database › Save As', 'Diagram › Save as SVG']));
test('recently used breaks a tie, but does not beat a better match', () => {
  const a = item('', 'Copy red'), b = item('', 'Copy tan'), c = item('', 'Recopy');
  assert.equal(Palette.search([a, b, c], 'copy', [c.key, b.key])[0], b);
});
test('one typing error is forgiven when nothing else fits', () => {
  for (const q of ['expotr', 'exprt', 'expport', 'ezport']) assert.ok(find(q)[0]?.startsWith('Export'), q);
  assert.deepEqual(find('zzzz'), []); assert.deepEqual(find('exq'), []);
});
test('empty and odd input', () => {
  assert.deepEqual(find(''), []); assert.deepEqual(find('  , › '), []);
  assert.deepEqual(find('.*('), []); assert.deepEqual(find('%'), []);
});
test('shortcuts are read from titles', () => {
  assert.equal(Palette.shortcut('x', 'Ctrl+S'), 'Ctrl+S'); assert.equal(Palette.shortcut('x', 'Ctrl+Enter or F5'), 'Ctrl+Enter or F5');
  assert.equal(Palette.shortcut('x', 'The statement at the cursor. Shift+F5'), 'Shift+F5'); assert.equal(Palette.shortcut('Undo', 'Undo: Edit'), 'Ctrl+Z'); assert.equal(Palette.shortcut('x', 'Sort'), '');
});
test('4000 tables are searched fast enough to type', () => {
  const many = Array.from({ length: 4000 }, (_, i) => table(`table_${i}`)).flat();
  Palette.search(many, 'warm up');
  const t = performance.now(); assert.equal(Palette.search(many, 'table_3999')[0].name, 'table_3999');
  assert.ok(performance.now() - t < 300);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('  ok    ' + name); }
  catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.stack.split('\n').slice(0, 8).join('\n        ')); }
}
console.log(`\n${tests.length - failed} of ${tests.length} tests passed`);
process.exitCode = failed ? 1 : 0;
