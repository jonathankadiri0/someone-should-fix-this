const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../discovery.js'), 'utf8');

function element() {
  return {
    children: [], listeners: {}, dataset: {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    addEventListener(type, listener) { this.listeners[type] = listener; },
    setAttribute() {}, focus() {}, scrollIntoView() {}
  };
}

async function fixture(hash) {
  const nodes = new Map();
  const document = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
    querySelector() { return element(); }, querySelectorAll() { return []; },
    createElement: element
  };
  const location = { hash };
  const listeners = {};
  const { createDiscovery } = vm.runInNewContext(`${source}\n({ createDiscovery })`, {
    document, location, setTimeout, clearTimeout, window: { addEventListener(type, listener) { listeners[type] = listener; } }
  });
  const posted = [];
  const selected = { id: 'ranked', text: 'Train platforms have no working lifts.' };
  const discovery = createDiscovery({
    browserId: 'browser', onSubmit() {}, onDiscover() {},
    onSelect(problem) { discovery.show({ item: problem }); },
    async request(url, options) {
      if (options?.method === 'POST') {
        const body = JSON.parse(options.body);
        posted.push(...(body.problemIds || [body.problemId]));
        return { streak: 1, seenToday: posted.length };
      }
      return url.startsWith('/api/leaderboard')
        ? { items: [{ problem: selected, counts: { like: 1, haveThisToo: 2, repost: 1 }, score: 2.5 }] } : { items: [] };
    }
  });
  await new Promise(setImmediate);
  return {
    discovery, posted,
    rankedMeta() { return document.getElementById('problem-ranking').children[0].children[0].children[1].children[1].textContent; },
    rankedScore() { return document.getElementById('problem-ranking').children[0].children[0].children[2].textContent; },
    openRankings() { location.hash = '#top-problems'; listeners.hashchange(); },
    chooseRanked() { document.getElementById('problem-ranking').children[0].children[0].listeners.click(); }
  };
}

test('rankings describe a single pay-for-a-fix reaction without calling it a like', async () => {
  const page = await fixture('#top-problems');
  assert.equal(page.rankedMeta(), '1 would pay for a fix · Same here: 2 · 1 repost');
  assert.equal(page.rankedScore(), '3 pts');
});

test('direct ranking selection records only the selected card, not a hidden shuffle card', async () => {
  const page = await fixture('#top-problems');
  page.discovery.show({ item: { id: 'hidden', text: 'Unseen shuffle card.' } });
  assert.deepEqual(page.posted, []);
  page.chooseRanked();
  assert.equal(page.discovery.activeView, 'discover');
  await page.discovery.flushActivity();
  assert.deepEqual(page.posted, ['ranked']);
});

test('returning from rankings does not record a late card hidden behind the list', async () => {
  const page = await fixture('#discover');
  page.discovery.show({ item: { id: 'visible', text: 'Actually viewed card.' } });
  page.openRankings();
  await new Promise(setImmediate);
  page.discovery.show({ item: { id: 'hidden', text: 'Unseen late shuffle card.' } });
  page.chooseRanked();
  await page.discovery.flushActivity();
  assert.deepEqual(page.posted, ['visible', 'ranked']);
  page.discovery.show({ item: { id: 'ranked', text: 'Train platforms have no working lifts.' } });
  await page.discovery.flushActivity();
  assert.deepEqual(page.posted, ['visible', 'ranked'], 'revisits remain deduplicated');
});

test('cards after the first are sent together in one batch', async () => {
  const page = await fixture('#discover');
  for (let i = 0; i < 10; i++) page.discovery.show({ item: { id: `card${i}`, text: `Problem number ${i}.` } });
  assert.deepEqual(page.posted, ['card0'], 'the first card checks in straight away');
  page.discovery.show({ item: { id: 'card10', text: 'Problem number 10.' } });
  assert.equal(page.posted.length, 11, 'ten queued cards go in one call');
});
