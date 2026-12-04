#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { createServer, request } = require("node:http");
const { once } = require("node:events");
const { test } = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");

function localUrl(value) {
  const url = new URL(value);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Tests require disposable local databases");
  return url;
}

function runMigration(...args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [require.resolve("./migrate-redis-to-supabase"), ...args], {
      env: process.env
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk) => { stdout += chunk; });
    proc.stderr.on("data", (chunk) => { stderr += chunk; });
    proc.on("error", reject);
    proc.on("exit", (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr)));
  });
}

test("Supabase preserves imported identities, moderation, rankings and reaction dedupe", async () => {
  localUrl(process.env.KV_REST_API_URL);
  const postgrest = localUrl(process.env.TEST_POSTGREST_URL);
  let saveDelay = 0;
  let saveStarted;
  let leaseReleased;
  let feed;
  const proxy = createServer(async (req, res) => {
    if (req.url.startsWith("/api/problems")) return feed(req, res);
    const delaySave = saveDelay && req.url.startsWith("/rest/v1/rpc/save_reserved_problem");
    if (delaySave) {
      saveStarted();
      await delay(saveDelay);
    }
    if (saveDelay && req.method === "DELETE" && req.url.startsWith("/rest/v1/generation_reservations")) {
      res.once("finish", leaseReleased);
    }
    const headers = { ...req.headers };
    delete headers.authorization;
    delete headers.apikey;
    const upstream = request(new URL(req.url.replace(/^\/rest\/v1/, ""), postgrest),
      { method: req.method, headers }, (result) => {
        res.writeHead(result.statusCode, result.headers);
        result.pipe(res);
      });
    upstream.on("error", () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  try {
    process.env.DATA_BACKEND = "supabase";
    process.env.SUPABASE_URL = `http://127.0.0.1:${proxy.address().port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "disposable-test-key";
    const { redis } = require("../api/_lib/store");
    const data = require("../api/_lib/supabase-data");
    const auth = require("../api/_lib/auth");
    const problems = require("../api/_lib/problems");
    const reactions = require("../api/_lib/reactions");
    const ai = require("../api/_lib/ai");
    feed = require("../api/problems");
    const { day } = require("../api/_lib/engagement");
    const user = "g_storage-test";
    const submission = randomUUID();
    const card = problems.toProblem("Store owners cannot compare repair prices for refrigerated display cases.", "community");
    const generated = problems.toProblem("Night shift cleaners cannot find late buses from office parks.", "generated");
    const cardWithAttribution = { ...card, spottedBy: "Ada" };
    const browser = randomUUID();
    const voteKey = `reactions:voters:${card.id}`;
    const token = randomUUID();
    const record = { id: submission, text: card.text, status: "approved", reason: null, problem: cardWithAttribution,
      userId: user, createdAt: "2026-11-24T00:00:00Z", showFirstName: true };
    await redis("HSET", `user:${user}`, "provider", "google", "providerName", "Ada Example",
      "providerGivenName", "Ada", "profile", JSON.stringify({ name: "Ada", gender: "prefer_not_to_say",
        role: "Own\u0000er \uD800", industries: ["Retail 🧾", "\uDC00Logistics"] }),
      "showFirstName", "1");
    await redis("SET", `session:${token}`, user, "EX", 60);
    for (const problem of [card, generated]) {
      const row = problem === card ? { ...cardWithAttribution, userId: user, submissionId: submission } : generated;
      await redis("HSET", problems.INDEX, problems.dedupeKey(problem.text), JSON.stringify(row));
      await redis("HSET", problems.POOLS[problem.source], problem.id, problem.text);
    }
    await redis("SET", `submission:${submission}`, JSON.stringify({ ...record, text: card.text + "\u0000",
      problem: { ...cardWithAttribution, text: card.text + "\u0000" } }));
    await redis("HSET", "reactions:wouldPay", card.id, 1);
    await redis("ZADD", "reactions:rank", 1, card.id);
    await redis("SADD", voteKey, `wouldPay:${browser}`);
    await redis("ZADD", `engagement:score:day:${day() - 1}`, 2, generated.id);

    const dryRun = await runMigration();
    assert.match(dryRun, /Dry run only/);
    assert.match(dryRun, /^Sanitized string values: 4$/m);
    assert.equal(await data.countProblems(), 0);
    const apply = ["--apply", "--target", process.env.SUPABASE_URL];
    const applied = await runMigration(...apply);
    assert.match(applied, /Snapshot imported/);
    assert.equal(dryRun.match(/^Snapshot digest: .+$/m)[0], applied.match(/^Snapshot digest: .+$/m)[0]);
    assert.match(await runMigration(...apply), /already imported/);
    assert.equal(await data.countProblems(), 2);
    assert.deepEqual(await problems.findById(card.id), cardWithAttribution);
    assert.deepEqual(await data.sampleProblems("generated", 5), [generated]);
    assert.equal((await data.result(data.table("submissions").select().eq("id", submission)))[0].problem.spottedBy, "Ada");
    const [importedSubmission] = await data.result(data.table("submissions").select().eq("id", submission));
    assert.equal(importedSubmission.text, card.text);
    assert.equal(importedSubmission.problem.text, card.text);

    const req = { headers: { cookie: `ssft_session=${token}` } };
    assert.equal((await auth.currentUser(req)).attributionName, "Ada");
    const { profile } = await auth.currentUser(req);
    assert.equal(profile.role, "Owner \uFFFD");
    assert.deepEqual(profile.industries, ["Retail 🧾", "\uFFFDLogistics"]);
    await auth.upsertUser({ provider: "google", subject: "storage-test", name: "New provider name", givenName: "Ada" });
    assert.equal((await auth.currentUser(req)).name, "Ada");
    const emailUser = (subject, name) => auth.upsertUser({ provider: "email", subject, name });
    const firstEmail = await emailUser("new-email", "New Reader");
    const legacyEmail = await emailUser("legacy-email");
    assert.equal(await auth.emailSignInName("legacy-email"), null);
    await emailUser("legacy-email", "Legacy Reader");
    await emailUser("legacy-email", "Ignored Replacement");
    const nullEmail = await emailUser("null-email");
    await data.result(data.table("users").update({ provider_name: null }).eq("id", nullEmail));
    await emailUser("null-email", "Null Reader");
    const emailRow = (id) => data.result(data.table("users").select("provider_name,provider_first_name").eq("id", id).single());
    for (const [id, name] of [[firstEmail, "New Reader"], [legacyEmail, "Legacy Reader"], [nullEmail, "Null Reader"]]) {
      assert.deepEqual(await emailRow(id), { provider_name: name, provider_first_name: null });
    }
    await auth.savePreference(user, "anonymousSpotter", true);
    assert.deepEqual(await auth.spotterIdentity(user), { anonymous: true });
    assert.equal((await reactions.record(card, "like", browser)).counted, false);
    const newBrowser = randomUUID();
    const results = await Promise.all([1, 2].map(() => reactions.record(card, "like", newBrowser)));
    assert.equal(results.filter(({ counted }) => counted).length, 1);
    assert.equal((await reactions.read([card.id]))[card.id].like, 2);
    assert.deepEqual((await reactions.board("week", 2)).map(({ problem }) => problem.id), [card.id, generated.id]);
    assert.equal((await reactions.board("all", 1))[0].problem.id, card.id);
    assert.equal((await reactions.hot(2)).length, 2);
    assert.deepEqual(await data.rankedSpotters("week", day(), 5), [{ id: user, points: 3 }]);

    const newCard = problems.toProblem("Freelancers cannot estimate how long clients take to approve invoices.", "community");
    assert.deepEqual((await Promise.all([problems.save(newCard), problems.save(newCard)])).sort(), [false, true]);
    await data.saveSubmission({ ...record, id: randomUUID(), problem: newCard });
    assert.equal((await data.result(data.table("submissions").select("id"))).length, 2);
    assert.equal(await redis("HLEN", problems.POOLS.community), 1);

    const reserve = (id) => data.reserveGeneration(id, 2, 2, 2, Date.now() + 5000);
    const reservations = [randomUUID(), randomUUID()];
    const slots = await Promise.all(reservations.map(reserve));
    assert.equal(slots[0] + slots[1], 1);
    const winner = reservations[slots.indexOf(1)];
    assert.equal(await reserve(winner), 1);
    await data.releaseGeneration(winner);
    const secondLease = randomUUID();
    assert.equal(await reserve(secondLease), 1);
    const [, row] = await Promise.all([
      data.releaseGeneration(secondLease),
      data.result(data.table("generation_daily_usage").select("candidates_reserved").single())
    ]);
    assert.equal(row.candidates_reserved, 2);
    assert.equal(await reserve(randomUUID()), 0);

    const candidate = problems.toProblem("Small bakeries cannot accurately predict how much bread they will sell each morning.", "generated");
    assert.equal(await data.saveGeneratedProblem(secondLease, problems.dedupeKey(candidate.text), candidate), false);
    const expired = randomUUID();
    assert.equal(await data.reserveGeneration(expired, 1, 2, 20, Date.now() - 1), 0);
    process.env.GENERATION_DAILY_CAP = "20";
    process.env.GENERATION_POOL_TARGET = "2";
    process.env.GENERATION_DEADLINE_MS = "2500";
    let generations = 0;
    ai.configured = () => true;
    ai.generateProblems = async () => { generations++; return [candidate.text]; };
    ai.checkProblems = async () => [{ valid: true }];

    const started = new Promise((resolve) => { saveStarted = resolve; });
    const released = new Promise((resolve) => { leaseReleased = resolve; });
    saveDelay = 2750;
    async function getFeed() {
      const response = await fetch(`${process.env.SUPABASE_URL}/api/problems?count=5`);
      assert.equal(response.status, 200);
      return (await response.json()).problems;
    }
    const pendingFeed = getFeed();
    await Promise.race([started, pendingFeed.then(() => assert.fail("Feed returned before a save was attempted"))]);
    assert.ok(!(await pendingFeed).some((card) => card.id === candidate.id));
    await Promise.race([released, delay(5000, undefined, { ref: false }).then(() => assert.fail("The delayed save's lease was not released"))]);
    assert.equal(await problems.findById(candidate.id), null, "A save reaching SQL after the feed deadline must not insert");

    saveDelay = 0;
    assert.ok((await getFeed()).some((card) => card.id === candidate.id), "A reserved card can still save before its deadline");
    assert.equal((await data.sampleProblems("generated", 5)).length, 2);
    await getFeed();
    assert.equal(generations, 2, "A full generated pool must not call AI");
    assert.equal(await redis("EXISTS", "gen:leases"), 0, "Supabase generation must not reserve slots in Redis");
  } finally {
    proxy.closeAllConnections();
    await new Promise((resolve) => proxy.close(resolve));
  }
});
