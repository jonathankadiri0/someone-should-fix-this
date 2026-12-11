const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../engagement.js'), 'utf8');
const { createReactionClient, createBrowserId } = vm.runInNewContext(`${source}\n({ createReactionClient, createBrowserId })`);
const uuid = '12345678-1234-4234-8234-123456789012';
function storage() {
  const values = new Map();
  return { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
function plain(value) { return JSON.parse(JSON.stringify(value)); }

test('LAN HTTP identity needs no secure-context-only randomUUID', () => {
  const id = createBrowserId({ getRandomValues: (bytes) => bytes.fill(17) });
  assert.equal(id, '11111111-1111-4111-9111-111111111111');
});

test('bundled seed records stay in sync with backend IDs and source statements', () => {
  const records = require('../seed-problems.json');
  const { toProblem } = require('../api/_lib/problems');
  assert.deepEqual(records, require('../problems.json').map((text) => toProblem(text, 'seed')));
});

test("reaction accessible names describe singular and plural counts", async () => {
  const elements = new Map();
  const document = { getElementById(id) {
    if (!elements.has(id)) {
      const attributes = new Map();
      elements.set(id, {
        attributes,
        addEventListener() {},
        classList: { toggle() {}, remove() {} },
        setAttribute: (name, value) => attributes.set(name, value)
      });
    }
    return elements.get(id);
  } };
  const { createEngagement } = vm.runInNewContext(`${source}\n({ createEngagement })`, {
    document, window: { addEventListener() {}, localStorage: storage() }, crypto: { randomUUID: () => uuid }
  });
  const engagement = createEngagement({
    async request(url) {
      if (url === '/api/reactions/top') return { problem: { id: 'top', text: 'Top problem' }, counts: { haveThisToo: 1, like: 2 } };
      assert.match(url, /^\/api\/reactions\?ids=/);
      const id = url.split('=')[1];
      const count = id === 'single' ? 1 : 2;
      return { counts: { [id]: { like: count, haveThisToo: count, repost: count, score: 2.5 } } };
    }
  });
  for (const [id, count] of [['single', 1], ['plural', 2]]) {
    engagement.show({ item: { id }, number: 1 });
    await new Promise(setImmediate);
    assert.equal(elements.get('would-pay').attributes.get('aria-label'), `I’d pay for a fix, ${count} would pay for a fix`);
    assert.equal(elements.get('have-this-too').attributes.get('aria-label'), `Same here: ${count}`);
    assert.equal(elements.get('share-problem').attributes.get('aria-label'), `Share this problem, ${count} ${count === 1 ? 'share' : 'shares'}`);
    assert.equal(elements.get('problem-score').textContent, `${count} would pay · ${count} ${count === 1 ? 'has' : 'have'} this`);
    assert.equal(elements.get('problem-score').title, '3 pts');
  }
  engagement.show({ item: { id: 'single' }, number: 25 });
  await new Promise(setImmediate);
  assert.match(elements.get('milestone-description').textContent, /Same here: 1 · 2 would pay for a fix/);
});

test('anonymous votes keep problem IDs and identity, dedupe double taps and survive reload', async () => {
  const disk = storage();
  const pending = deferred();
  const requests = [];
  const client = createReactionClient(async (url, options) => {
    requests.push({ url, ...JSON.parse(options.body) });
    return pending.promise;
  }, disk, () => uuid);
  const action = client.react('api-id', 'haveThisToo');
  assert(client.pending('api-id', 'haveThisToo'));
  await client.react('api-id', 'haveThisToo');
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], { url: '/api/reactions', problemId: 'api-id', reaction: 'haveThisToo', browserId: uuid });
  pending.resolve({ counted: true, counts: { haveThisToo: 7, wouldPay: 2 } });
  await action;
  const reloaded = createReactionClient(() => assert.fail('Duplicate request'), disk, () => assert.fail('Identity changed'));
  assert(reloaded.voted('api-id', 'haveThisToo'));
  assert(!reloaded.voted('api-id', 'wouldPay'));
  await reloaded.react('api-id', 'haveThisToo');
});

test('server deduplication is authoritative even without a local vote marker', async () => {
  const client = createReactionClient(async () => ({ counted: false, counts: { haveThisToo: 3, wouldPay: 9 } }), storage(), () => uuid);
  await client.react('same', 'wouldPay');
  assert(client.voted('same', 'wouldPay'));
  assert.deepEqual(plain(client.counts.get('same')), { haveThisToo: 3, like: 9, repost: 0, score: null });
});

test('failed votes are not recorded and can be retried', async () => {
  let requests = 0;
  const client = createReactionClient(async () => {
    if (++requests === 1) throw new Error('Offline');
    return { counted: true, counts: { haveThisToo: 1, wouldPay: 0 } };
  }, storage(), () => uuid);
  await assert.rejects(client.react('retry', 'haveThisToo'), /Offline/);
  assert(!client.pending('retry', 'haveThisToo'));
  assert(!client.voted('retry', 'haveThisToo'));
  assert(!client.counts.has('retry'));
  await client.react('retry', 'haveThisToo');
  assert(client.voted('retry', 'haveThisToo'));
});

test('late count preloads cannot roll back a completed vote', async () => {
  const loading = deferred();
  const client = createReactionClient(async (url) => url.startsWith('/api/reactions?') ? loading.promise
    : { counted: true, counts: { haveThisToo: 5, wouldPay: 2 } }, storage(), () => uuid);
  const preload = client.preload([{ id: 'race' }]);
  await client.react('race', 'haveThisToo');
  loading.resolve({ counts: { race: { haveThisToo: 4, wouldPay: 2 } } });
  await preload;
  assert.equal(client.counts.get('race').haveThisToo, 5);
});

test('two different reactions resolving out of order retain both authoritative counts', async () => {
  const first = deferred(), second = deferred();
  const client = createReactionClient(async (url, options) => JSON.parse(options.body).reaction === 'haveThisToo'
    ? first.promise : second.promise, storage(), () => uuid);
  const a = client.react('parallel', 'haveThisToo');
  const b = client.react('parallel', 'wouldPay');
  second.resolve({ counted: true, counts: { haveThisToo: 6, wouldPay: 4 } });
  await b;
  first.resolve({ counted: true, counts: { haveThisToo: 6, wouldPay: 3 } });
  await a;
  assert.deepEqual(plain(client.counts.get('parallel')), { haveThisToo: 6, like: 4, repost: 0, score: null });
});

test('blocked browser storage still supports in-memory deduplication', async () => {
  const blocked = { getItem() { throw new Error('Blocked'); }, setItem() { throw new Error('Blocked'); } };
  const client = createReactionClient(async () => ({ counted: true, counts: { haveThisToo: 1, wouldPay: 0 } }), blocked, () => uuid);
  await client.react('private', 'haveThisToo');
  assert(client.voted('private', 'haveThisToo'));
});

test('two already-open tabs preserve each other’s markers', async () => {
  const disk = storage();
  const request = async () => ({ counted: true, counts: { haveThisToo: 1, wouldPay: 1 } });
  const a = createReactionClient(request, disk, () => uuid);
  const b = createReactionClient(request, disk, () => uuid);
  await Promise.all([a.react('a', 'haveThisToo'), b.react('b', 'wouldPay')]);
  const reloaded = createReactionClient(request, disk, () => uuid);
  for (const client of [a, b, reloaded]) {
    assert(client.voted('a', 'haveThisToo'));
    assert(client.voted('b', 'wouldPay'));
  }
});

test('count preloads respect the 20-id API limit', async () => {
  let requested;
  const client = createReactionClient(async (url) => { requested = url; return { counts: {} }; }, storage(), () => uuid);
  await client.preload(Array.from({ length: 30 }, (_, id) => ({ id: String(id) })));
  assert.equal(new URL(requested, 'https://example.test').searchParams.get('ids').split(',').length, 20);
});

test('canonical like responses preserve server score and repost counts', async () => {
  let sent;
  const client = createReactionClient(async (url, options) => {
    sent = JSON.parse(options.body);
    return { counted: true, counts: { haveThisToo: 2, like: 4, repost: 3 }, score: 18.9 };
  }, storage(), () => uuid);
  await client.react('canonical', 'like');
  assert.equal(sent.reaction, 'like');
  assert.equal(sent.browserId, client.browserId);
  assert.deepEqual(plain(client.counts.get('canonical')), { haveThisToo: 2, like: 4, repost: 3, score: 18.9 });
});

test('legacy independent and serialized wouldPay votes stay liked without another POST', async () => {
  for (const serialized of [false, true]) {
    const disk = storage();
    if (serialized) disk.setItem('ssft:reactions', JSON.stringify(['old:wouldPay']));
    else disk.setItem('ssft:reaction:old:wouldPay', '1');
    const client = createReactionClient(() => assert.fail('Duplicate migrated like'), disk, () => uuid);
    assert(client.voted('old', 'like'));
    await client.react('old', 'like');
  }
});

test('repost counting is independently deduped without blocking likes', async () => {
  let posts = 0;
  const client = createReactionClient(async () => {
    posts += 1;
    return { counted: true, counts: { haveThisToo: 0, like: 0, repost: 1 }, score: 2 };
  }, storage(), () => uuid);
  await client.react('shared', 'repost');
  await client.react('shared', 'repost');
  assert.equal(posts, 1);
  assert(!client.voted('shared', 'like'));
  assert(client.voted('shared', 'repost'));
});

test('late older reaction responses cannot roll back a newer weighted score', async () => {
  const first = deferred(), second = deferred();
  const client = createReactionClient(async (url, options) => JSON.parse(options.body).reaction === 'haveThisToo' ? first.promise : second.promise, storage(), () => uuid);
  const a = client.react('score-race', 'haveThisToo');
  const b = client.react('score-race', 'like');
  second.resolve({ counted: true, counts: { haveThisToo: 2, like: 2, repost: 1 }, score: 10 });
  await b;
  first.resolve({ counted: true, counts: { haveThisToo: 2, like: 1, repost: 1 }, score: 7 });
  await a;
  assert.equal(client.counts.get('score-race').score, 10);
});
