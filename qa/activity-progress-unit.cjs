"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createActivityProgress, localDay, summarizeProgress } = require("../activity-progress");

function harness(storage) {
  let today = 20791;
  let summary;
  let ids = 0;
  const request = async (url, options) => {
    assert.match(url, /^\/api\/activity\?mode=progress/);
    if (options.body) {
      const { snapshot, localDay } = JSON.parse(options.body);
      return summarizeProgress([snapshot], localDay);
    }
    return summarizeProgress([], today);
  };
  const progress = createActivityProgress({ storage, request, makeId: () => String(++ids),
    onChange: (data) => { summary = data; }, now: () => today });
  return { progress, get summary() { return summary; }, advance(days) { today += days; } };
}

test("one swipe per local day maintains the streak, including when storage throws", async () => {
  const memory = harness(new Proxy({}, { get() { throw Error("Storage blocked"); } }));
  assert.equal(localDay(new Date(2026, 2, 9, 0, 1)) - localDay(new Date(2026, 2, 8, 23, 59)), 1);
  memory.progress.swipe();
  memory.progress.swipe();
  assert.equal(memory.summary.streak, 1);
  memory.advance(1);
  memory.progress.swipe();
  assert.equal(memory.summary.streak, 2);
  assert.equal(memory.summary.seenTotal, 3);
  memory.advance(2);
  await memory.progress.refresh();
  assert.equal(memory.summary.streak, 0);
  assert.equal(memory.summary.best, 2);
});

test("successful merge transfers reactions and clears anonymous progress without resetting the cap", async () => {
  const entries = new Map();
  const storage = { getItem: entries.get.bind(entries), setItem: entries.set.bind(entries), removeItem: entries.delete.bind(entries) };
  const fixture = harness(storage);
  for (let i = 0; i < 5; i++) fixture.progress.swipe();
  fixture.progress.shown(5);
  fixture.progress.dismiss();
  const vote = "abcdef0123456789:like";
  fixture.progress.react(vote);
  fixture.progress.setOwner("user");
  assert.equal(fixture.progress.availablePrompt(), 0);
  await fixture.progress.refresh();
  assert.equal(fixture.summary.seenTotal, 5);
  assert.equal(fixture.progress.hasReaction(vote), true);
  assert.equal(entries.has("ssft:anonymous-progress"), false);
  assert.equal(entries.has("ssft:pending-progress:user"), false);
  fixture.progress.setOwner(null);
  assert.equal(fixture.progress.hasReaction(vote), false);
  assert.equal(fixture.progress.availablePrompt(), 0);
});

test("offers only at 8 and 25 swipes, persisting dismissal across visits", () => {
  const entries = new Map();
  const storage = { getItem: entries.get.bind(entries), setItem: entries.set.bind(entries) };
  let { progress } = harness(storage);
  for (let i = 0; i < 7; i++) progress.swipe();
  assert.equal(progress.availablePrompt(), 0);
  progress.swipe();
  assert.equal(progress.availablePrompt(), 8);
  progress.shown(8);
  progress.dismiss();
  ({ progress } = harness(storage));
  for (let i = 0; i < 16; i++) progress.swipe();
  assert.equal(progress.availablePrompt(), 0);
  progress.swipe();
  assert.equal(progress.availablePrompt(), 25);
  progress.shown(25);
  progress.dismiss();
  for (let i = 0; i < 30; i++) progress.swipe();
  assert.equal(progress.availablePrompt(), 0);
});

test("visitors who already saw the old 5-swipe card still get the 25-swipe card", () => {
  const entries = new Map([["ssft:signup-card", JSON.stringify({ total: 6, shown: 5, dismissed: true })]]);
  const storage = { getItem: entries.get.bind(entries), setItem: entries.set.bind(entries) };
  const { progress } = harness(storage);
  for (let i = 0; i < 18; i++) progress.swipe();
  assert.equal(progress.availablePrompt(), 0);
  progress.swipe();
  assert.equal(progress.availablePrompt(), 25);
});

test("merging dates stitches adjacent days but does not add overlapping streaks", () => {
  const first = { total: 4, days: { 20789: 1, 20790: 3 }, reactions: ["a"] };
  const second = { total: 2, days: { 20790: 1, 20791: 1 }, reactions: ["a", "b"] };
  assert.deepEqual(summarizeProgress([first, second], 20791),
    { streak: 3, best: 3, seenToday: 1, seenTotal: 6, reactions: ["a", "b"] });
});

test("an existing browser streak continues with local swipes and transfers without counting legacy views", async () => {
  const entries = new Map();
  const storage = { getItem: entries.get.bind(entries), setItem: entries.set.bind(entries), removeItem: entries.delete.bind(entries) };
  const snapshots = new Map();
  const last = 20790;
  const day = localDay(new Date((last + 1) * 86400000 - 1)) + 1;
  let updated, ids = 0;
  const progress = createActivityProgress({ storage, makeId: () => String(++ids), now: () => day,
    onChange: (summary) => { updated = summary; },
    request: async (url, options) => {
      if (url.includes("legacy=1")) return { legacy: { last, streak: 3, best: 7 }, seenTotal: 42 };
      if (options.body) {
        const { snapshot } = JSON.parse(options.body);
        snapshots.set(snapshot.id, snapshot);
      }
      return summarizeProgress(snapshots.values(), day);
    } });
  await progress.importBrowserActivity("browser");
  assert.equal(updated.streak, 3);
  assert.equal(updated.best, 7);
  progress.swipe();
  assert.deepEqual(updated, { streak: 4, best: 7, seenToday: 1, seenTotal: 1, reactions: [] });
  progress.setOwner("user");
  await progress.refresh();
  assert.deepEqual(updated, { streak: 4, best: 7, seenToday: 1, seenTotal: 1, reactions: [] });
  progress.setOwner(null);
  await progress.importBrowserActivity("browser");
  assert.equal(updated.best, 0);
});

test("a UTC browser streak tolerates the date boundary east and west of UTC", async (t) => {
  const before = process.env.TZ;
  t.after(() => { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; });
  for (const [tz, lastVisit, nextVisit, expected] of [
    ["Asia/Tokyo", "2026-12-02T10:00:00Z", "2026-12-03T03:00:00Z", 4],
    ["Asia/Tokyo", "2026-12-02T22:00:00Z", "2026-12-03T22:00:00Z", 4],
    ["Asia/Tokyo", "2026-12-02T10:00:00Z", "2026-12-02T12:00:00Z", 3],
    ["Asia/Tokyo", "2026-12-02T10:00:00Z", "2026-12-05T03:00:00Z", 1],
    ["America/Los_Angeles", "2026-12-03T03:00:00Z", "2026-12-03T18:00:00Z", 4],
    ["America/Los_Angeles", "2026-12-03T03:00:00Z", "2026-12-03T05:00:00Z", 3],
    ["America/Los_Angeles", "2026-12-03T03:00:00Z", "2026-12-05T18:00:00Z", 1]
  ]) {
    process.env.TZ = tz;
    const entries = new Map();
    const storage = { getItem: entries.get.bind(entries), setItem: entries.set.bind(entries) };
    let today = localDay(new Date(nextVisit));
    let updated, reads = 0;
    const create = () => createActivityProgress({ storage, makeId: () => "local", now: () => today,
      onChange: (summary) => { updated = summary; },
      request: async () => {
        reads++;
        return { legacy: { last: Math.floor(Date.parse(lastVisit) / 86400000), streak: 3, best: 3 } };
      } });
    const progress = create();
    await progress.importBrowserActivity("browser");
    progress.swipe();
    assert.equal(updated.streak, expected, `${tz}, ${lastVisit} → ${nextVisit}`);
    progress.swipe();
    assert.equal(updated.streak, expected, "another swipe on the same day does not extend the streak");
    today++;
    const reloaded = create();
    await reloaded.importBrowserActivity("browser");
    reloaded.swipe();
    assert.equal(updated.streak, expected + 1, "reloading preserves the first swipe date used for the merge");
    assert.equal(reads, 1);
  }
});

test("failed account progress saves survive reload and sign-out without leaking to other accounts", async () => {
  const entries = new Map();
  const storage = { getItem: entries.get.bind(entries), setItem: entries.set.bind(entries), removeItem: entries.delete.bind(entries) };
  const day = 20791;
  const vote = "abcdef0123456789:like";
  let offline = true, ids = 0, updated;
  const snapshots = new Map();
  const create = () => createActivityProgress({ storage, makeId: () => String(++ids), now: () => day,
    onChange: (summary) => { updated = summary; },
    request: async (_, options) => {
      if (offline) throw new Error("Offline");
      if (options.body) {
        const { owner, snapshot } = JSON.parse(options.body);
        assert.equal(owner, "reader");
        snapshots.set(snapshot.id, snapshot);
      }
      return summarizeProgress(snapshots.values(), day);
    } });
  let progress = create();
  progress.setOwner("reader");
  progress.swipe();
  progress.react(vote);
  await progress.refresh();
  progress.setOwner(null);
  progress = create();
  progress.setOwner("other");
  assert.equal(progress.hasReaction(vote), false);
  progress.setOwner("reader");
  assert.equal(progress.hasReaction(vote), true);
  offline = false;
  await progress.refresh();
  assert.deepEqual(updated, { streak: 1, best: 1, seenToday: 1, seenTotal: 1, reactions: [vote] });
  assert.equal(entries.has("ssft:pending-progress:reader"), false);
});

test("an open tab does not restore anonymous progress merged by another tab", async () => {
  const entries = new Map();
  const storage = { getItem: entries.get.bind(entries), setItem: entries.set.bind(entries), removeItem: entries.delete.bind(entries) };
  const first = harness(storage);
  first.progress.swipe();
  const vote = "abcdef0123456789:like";
  first.progress.react(vote);
  const previousId = JSON.parse(entries.get("ssft:anonymous-progress")).id;
  const second = harness(storage);
  second.progress.setOwner("reader");
  await second.progress.refresh();
  assert.equal(second.summary.seenTotal, 1);
  assert.equal(entries.has("ssft:anonymous-progress"), false);
  first.progress.swipe();
  assert.equal(first.summary.seenTotal, 1);
  assert.equal(first.progress.hasReaction(vote), false);
  assert.notEqual(JSON.parse(entries.get("ssft:anonymous-progress")).id, previousId);
});
