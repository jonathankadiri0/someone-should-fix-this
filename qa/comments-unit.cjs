const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { cleanBody, authorName, MAX_LENGTH } = require('../api/_lib/comments');
const source = fs.readFileSync(path.join(__dirname, '../comments.js'), 'utf8');
const { cleanCommentBody, relativeTime, mergeComments, COMMENT_MAX } = vm.runInNewContext(`${source}\n({ cleanCommentBody, relativeTime, mergeComments, COMMENT_MAX })`);

test('comment bodies are trimmed, whitespace-collapsed and 1-500 characters', () => {
  assert.equal(cleanBody('  Fix   the\n\n bins\t please  '), 'Fix the bins please');
  assert.equal(cleanBody('a'), 'a');
  assert.equal(cleanBody('x'.repeat(500)), 'x'.repeat(500));
  assert.equal(cleanBody(`  ${'x'.repeat(500)}   `), 'x'.repeat(500));
  assert.equal(cleanBody('x'.repeat(501)), null);
  assert.equal(cleanBody(`${'x '.repeat(250)}x`), null);
  for (const empty of ['', '   ', '\n\t', '\u0000\u0007']) assert.equal(cleanBody(empty), null);
  for (const wrong of [undefined, null, 42, ['hi'], { body: 'hi' }]) assert.equal(cleanBody(wrong), null);
  assert.equal(cleanBody('nul\u0000byte'), 'nulbyte');
  assert.equal(cleanBody('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>', 'kept as text; the UI renders it with textContent');
  assert.equal(MAX_LENGTH, 500);
  assert.equal(COMMENT_MAX, MAX_LENGTH);
});

test('the client counts characters the same way the server validates them', () => {
  for (const text of ['  Fix   the\n bins ', 'x'.repeat(500), '   ']) {
    assert.equal(cleanCommentBody(text), cleanBody(text) ?? '');
  }
});

test('author names are first names only, or Anonymous', () => {
  assert.equal(authorName({ name: 'Aoife Byrne' }), 'Aoife');
  assert.equal(authorName({ name: '  Jonathan   Kadiri ' }), 'Jonathan');
  assert.equal(authorName({ name: 'Cher' }), 'Cher');
  assert.equal(authorName({ name: 'Aoife Byrne', anonymous: true }), 'Anonymous');
  for (const missing of [undefined, null, '', '   ']) assert.equal(authorName({ name: missing }), 'Anonymous');
  assert.equal(authorName(undefined), 'Anonymous');
  assert.equal(authorName({ name: 'x'.repeat(80) }).length, 40);
});

test('comment times read like "2m" and "3h"', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const ago = (seconds) => new Date(now - seconds * 1000).toISOString();
  assert.equal(relativeTime(ago(5), now), 'now');
  assert.equal(relativeTime(ago(-30), now), 'now');
  assert.equal(relativeTime(ago(120), now), '2m');
  assert.equal(relativeTime(ago(3 * 3600 + 59), now), '3h');
  assert.equal(relativeTime(ago(2 * 86400), now), '2d');
  assert.match(relativeTime(ago(30 * 86400), now), /\d/);
});

test('a slow list load keeps comments posted or removed while it was loading', () => {
  const server = [{ id: 'a' }, { id: 'b' }];
  const posted = { id: 'c' };
  const pending = { id: 'pending-1' };
  const ids = (list) => JSON.parse(JSON.stringify(list)).map((comment) => comment.id);
  assert.deepEqual(ids(mergeComments([], [posted], new Set())), ['c']);
  assert.deepEqual(ids(mergeComments(server, [posted, pending], new Set(['b']))), ['a', 'c', 'pending-1']);
  assert.deepEqual(ids(mergeComments([...server, posted], [posted], new Set())), ['a', 'b', 'c'], 'no duplicate once the server has it');
});
