const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Exercise the actual pure deck/request functions without starting the DOM app.
const source = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
function load(fetch = async () => { throw new Error('Unexpected request'); }) {
  const context = vm.createContext({ Math, fetch, AbortController, setTimeout, clearTimeout });
  vm.runInContext(source.slice(0, source.indexOf('(() => {')), context);
  return context;
}
function seeded(seed) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
}
function problem(id, source = 'generated') { return { id, text: `Problem ${id}.`, source }; }

test('shuffle rounds never repeat early or at a seam, including one/two-card pools', () => {
  const { createProblemDeck } = load();
  for (const count of [1, 2, 3, 10, 40]) {
    for (let seed = 1; seed <= 100; seed++) {
      const deck = createProblemDeck(Array.from({ length: count }, (_, i) => problem(String(i))), seeded(seed));
      let previous;
      let number = 0;
      for (let round = 0; round < 100; round++) {
        const seen = new Set();
        for (let i = 0; i < count; i++) {
          const state = deck.next();
          assert.equal(state.number, ++number);
          assert.equal(state.canGoBack, number > 1);
          if (count > 1) assert.notEqual(state.problem, previous);
          seen.add(state.problem);
          previous = state.problem;
        }
        assert.equal(seen.size, count);
      }
    }
  }
});

test('batches dedupe both IDs and text, even if IDs or case differ', () => {
  const deck = load().createProblemDeck([problem('one'), problem('two')], seeded(5));
  assert.equal(deck.add([problem('one'), { id: 'different', text: '  PROBLEM TWO.  ' }, null, { text: '' }]), 0);
  assert.equal(deck.add([problem('three'), problem('three')]), 1);
  assert.equal(deck.remaining, 3);
  assert.equal(new Set(Array.from({ length: 3 }, () => deck.next().item.id)).size, 3);
});

test('fresh batches take priority over an already-started fallback round', () => {
  const deck = load().createProblemDeck([problem('old1'), problem('old2')], seeded(9));
  deck.next();
  deck.next();
  deck.next(); // Generation was unavailable; one fallback card remains.
  const fresh = Array.from({ length: 10 }, (_, i) => problem(`fresh${i}`));
  deck.add(fresh);
  const shown = Array.from({ length: fresh.length }, () => deck.next().item.id);
  assert.equal(new Set(shown).size, fresh.length);
  assert(shown.every((id) => id.startsWith('fresh')));
});

test('late batches never change back/forward history or its counter', () => {
  const deck = load().createProblemDeck([problem('a'), problem('b'), problem('c')], seeded(42));
  const history = Array.from({ length: 3 }, () => deck.next().problem);
  assert.equal(deck.back().problem, history[1]);
  assert.equal(deck.back().problem, history[0]);
  assert.equal(deck.back().number, 1);
  deck.add([problem('d'), problem('e')]);
  assert.equal(deck.next().problem, history[1]);
  assert.equal(deck.next().problem, history[2]);
  assert.equal(deck.next().number, 4);
});

test('See it inserts a community card into history without re-dealing it', () => {
  const deck = load().createProblemDeck([problem('a'), problem('b'), problem('c')], seeded(12));
  const first = deck.next();
  const second = deck.next();
  deck.back();
  const own = problem('own', 'community');
  deck.add([own]);
  const shown = deck.show(own);
  assert.equal(shown.number, 2);
  assert.equal(shown.item.source, 'community');
  assert.equal(deck.back().problem, first.problem);
  assert.equal(deck.next().problem, own.text);
  assert.equal(deck.next().problem, second.problem);
  assert.notEqual(deck.next().problem, own.text);
});

test('See it does not create an adjacent duplicate of the current problem', () => {
  const deck = load().createProblemDeck([problem('a'), problem('b')]);
  const first = deck.next();
  assert.equal(deck.show(first.item).number, 1);
  assert.notEqual(deck.next().problem, first.problem);
});

test('See it reuses the next history visit instead of duplicating it', () => {
  const deck = load().createProblemDeck([problem('a'), problem('b'), problem('c'), problem('d')]);
  deck.next();
  const second = deck.next();
  const third = deck.next();
  deck.back();
  deck.back();
  assert.equal(deck.show(second.item).number, 2);
  const following = deck.next();
  assert.equal(following.problem, third.problem);
  assert.equal(following.number, 3);
});

test('API requests use same-origin cookies and JSON bodies; 204 has no JSON', async () => {
  let received;
  const { apiRequest } = load(async (url, options) => {
    received = { url, options };
    return { ok: true, status: 204, json: () => { throw new Error('204 must not parse JSON'); } };
  });
  assert.equal(await apiRequest('/api/auth/logout', { method: 'POST', body: '{}' }), null);
  assert.equal(received.options.credentials, 'same-origin');
  assert.equal(received.options.headers['Content-Type'], 'application/json');
  assert.equal(received.options.cache, 'no-store');
});

test('API errors retain machine codes/status and do not turn failures into success', async () => {
  const { apiRequest } = load(async () => ({ ok: false, status: 429, json: async () => ({ error: 'rate_limited' }) }));
  await assert.rejects(apiRequest('/api/submissions', { method: 'POST', body: '{}' }), (error) =>
    error.code === 'rate_limited' && error.status === 429);
});

test('API requests abort instead of hanging forever', async () => {
  const { apiRequest } = load((url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  await assert.rejects(apiRequest('/api/problems?count=10', {}, 5), { name: 'AbortError' });
});
