/* Run with:  node tests/welcome.test.js      Tests of the tour that need no browser. */
const assert = require('node:assert/strict');
const Welcome = require('../js/welcome.js');
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const overlap = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const card = { width: 310, height: 200 }, desk = { width: 1360, height: 820 };

test('the card goes below a bar at the top', () => {
  const p = Welcome.place({ x: 400, y: 8, width: 940, height: 34 }, card, desk);
  assert.deepEqual(p.hole, { x: 397, y: 5, width: 946, height: 40 }); assert.deepEqual(p.card, { x: 397, y: 57 });
});
test('the card goes above the status line', () => assert.equal(Welcome.place({ x: 0, y: 790, width: 1360, height: 30 }, card, desk).card.y, 790 - 3 - 12 - 200));
test('the card goes beside a tall panel, right or left', () => {
  assert.equal(Welcome.place({ x: 14, y: 90, width: 196, height: 700 }, card, desk).card.x, 225);
  assert.equal(Welcome.place({ x: 1016, y: 90, width: 330, height: 700 }, card, desk).card.x, 1016 - 3 - 12 - 310);
});
test('a target that fills the screen is cut, not covered', () => {
  const p = Welcome.place({ x: 0, y: 0, width: 390, height: 844 }, { width: 374, height: 190 }, { width: 390, height: 844 });
  assert.equal(p.card.y, 844 - 8 - 190); assert.equal(p.hole.y + p.hole.height, p.card.y - 12); assert.ok(p.hole.height > 600);
});
test('never outside the screen, never on top of the target, whatever the sizes', () => {
  let seed = 7;
  const random = n => { seed = seed * 48271 % 2147483647; return seed % n; };
  for (let i = 0; i < 20000; i++) {
    const screen = { width: 320 + random(1500), height: 500 + random(900) }, size = { width: Math.min(310, screen.width - 16), height: 120 + random(110) };
    const target = { x: random(screen.width), y: random(screen.height), width: 20 + random(screen.width), height: 20 + random(screen.height) };
    const p = Welcome.place(target, size, screen), about = JSON.stringify({ screen, size, target, p });
    assert.ok(!overlap(p.hole, p.card), about); assert.ok(p.hole.width > 0 && p.hole.height > 0, about);
    assert.ok(p.card.x >= 8 && p.card.y >= 8 && p.card.x + size.width <= screen.width - 8 && p.card.y + size.height <= screen.height - 8, about);
  }
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('  ok    ' + name); }
  catch (e) { failed++; console.log('  FAIL  ' + name + '\n        ' + e.stack.split('\n').slice(0, 4).join('\n        ')); }
}
console.log(`\n${tests.length - failed} of ${tests.length} tests passed`);
process.exitCode = failed ? 1 : 0;
