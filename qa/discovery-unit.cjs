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
    document, location, window: { addEventListener(type, listener) { listeners[type] = listener; } }
  });
  const posted = [];
  const selected = { id: 'ranked', text: 'Train platforms have no working lifts.' };
  const discovery = createDiscovery({
    browserId: 'browser', onSubmit() {}, onDiscover() {},
    onSelect(problem) { discovery.show({ item: problem }); },
    async request(url, options) {
      if (options?.method === 'POST') {
        posted.push(JSON.parse(options.body).problemId);
        return { streak: 1, seenToday: posted.length };
      }
      return url.startsWith('/api/leaderboard') ? { items: [{ problem: selected }] } : { items: [] };
    }
  });
  await new Promise(setImmediate);
  return {
    discovery, posted,
    openRankings() { location.hash = '#top-problems'; listeners.hashchange(); },
    chooseRanked() { document.getElementById('problem-ranking').children[0].children[0].listeners.click(); }
  };
}

test('direct ranking selection records only the selected card, not a hidden shuffle card', async () => {
  const page = await fixture('#top-problems');
  page.discovery.show({ item: { id: 'hidden', text: 'Unseen shuffle card.' } });
  assert.deepEqual(page.posted, []);
  page.chooseRanked();
  assert.equal(page.discovery.activeView, 'discover');
  assert.deepEqual(page.posted, ['ranked']);
});

test('returning from rankings does not record a late card hidden behind the list', async () => {
  const page = await fixture('#discover');
  page.discovery.show({ item: { id: 'visible', text: 'Actually viewed card.' } });
  page.openRankings();
  await new Promise(setImmediate);
  page.discovery.show({ item: { id: 'hidden', text: 'Unseen late shuffle card.' } });
  page.chooseRanked();
  assert.deepEqual(page.posted, ['visible', 'ranked']);
  page.discovery.show({ item: { id: 'ranked', text: 'Train platforms have no working lifts.' } });
  assert.deepEqual(page.posted, ['visible', 'ranked'], 'revisits remain deduplicated');
});
