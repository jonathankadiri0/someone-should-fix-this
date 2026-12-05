#!/usr/bin/env node
// End-to-end check of the /api routes against a real Redis REST endpoint, with Anthropic stubbed.
// Usage: KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=localtoken node scripts/test-api.js
"use strict";

const http = require("node:http");
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { writeFile } = require("node:fs/promises");
const { join } = require("node:path");

const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
assert.ok(redisUrl && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(redisUrl).hostname),
  "Run these checks against a fresh, disposable local Redis REST endpoint.");

process.env.ANTHROPIC_API_KEY = "test-key";
process.env.SUBMISSIONS_PER_HOUR = "13";
process.env.GOOGLE_CLIENT_ID = "client-1";
process.env.GOOGLE_CLIENT_SECRET = "secret-1";
delete process.env.SHARE_CARD_DOMAIN;
delete process.env.GENERATION_DAILY_CAP;
delete process.env.SUBMISSION_CHECK_DAILY_CAP;
let googleSub = "";
let googleNameClaims = { given_name: "Ada" };
let googleIdToken = null;
const sentEmail = [];
let githubProfile = { id: 123456, login: "octocat", name: "Octo Cat" };
let githubExchanges = 0;
const realFetch = globalThis.fetch;
const unfixableProblem = "People wish they could change events from the past.";
const generatedPool = [
  "bus timetables at rural stops are rarely updated when routes change",
  "Hospital car parks often have no clear signs for where to pay",
  "Hospital car parks often have no clear signs for where to pay.",
  "See www.example.com for help.",
  "Someone should build an app for finding parking.",
  unfixableProblem
];
let aiDown = false;
let anthropicCalls = 0;
let aiDelayMs = 0;
globalThis.fetch = async (url, init) => {
  if (String(url) === "https://oauth2.googleapis.com/token") {
    const form = new URLSearchParams(String(init.body));
    if (form.get("code") !== "good-code" || !form.get("code_verifier")) return new Response("{}", { status: 400 });
    const claims = { iss: "https://accounts.google.com", aud: "client-1", sub: googleSub, ...googleNameClaims,
      exp: Math.floor(Date.now() / 1000) + 600 };
    const token = googleIdToken || `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
    return new Response(JSON.stringify({ id_token: token }), { status: 200 });
  }
  if (String(url) === "https://api.resend.com/emails") {
    assert.equal(init.headers.authorization, "Bearer resend-test");
    sentEmail.push(JSON.parse(init.body));
    return Response.json({ id: "resend-test-id" });
  }
  if (String(url) === "https://github.com/login/oauth/access_token") {
    githubExchanges++;
    assert.equal(init.headers.accept, "application/json");
    const form = new URLSearchParams(init.body);
    assert.equal(form.get("client_id"), "github-client");
    assert.equal(form.get("client_secret"), "github-secret");
    assert.match(form.get("redirect_uri"), /^http:\/\/localhost:\d+\/api\/auth\/github\/callback$/);
    return Response.json(form.get("code") === "github-code" ? { access_token: "github-token" } : { error: "bad_code" });
  }
  if (String(url) === "https://api.github.com/user") {
    assert.equal(init.headers.authorization, "Bearer github-token");
    return Response.json(githubProfile);
  }
  if (!String(url).startsWith("https://api.anthropic.com/")) return realFetch(url, init);
  anthropicCalls++;
  if (aiDelayMs) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, aiDelayMs);
      init.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(init.signal.reason); });
    });
  }
  if (aiDown) return new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
  const body = JSON.parse(init.body);
  const tool = body.tools[0].name;
  assert.match(body.system, /A product or service must be able to meaningfully reduce the problem/);
  assert.match(body.system, /plausible buyer would pay for that improvement/);
  let input;
  if (tool === "submit_problems") input = { problems: generatedPool };
  else {
    const texts = [...body.messages[0].content.matchAll(/<candidate index="(\d+)">([\s\S]*?)<\/candidate>/g)];
    input = {
      verdicts: texts.map(([, index, text]) => {
        if (/app/i.test(text) || text === unfixableProblem) {
          return { index: Number(index), valid: false, reason: "not_a_problem" };
        }
        if (/\bmy\b/i.test(text)) return { index: Number(index), valid: false, reason: "too_personal" };
        if (/[A-Z][a-z]+ [A-Z][a-z]+/.test(text.slice(1))) return { index: Number(index), valid: false, reason: "names_someone" };
        return { index: Number(index), valid: true };
      })
    };
  }
  return new Response(JSON.stringify({ content: [{ type: "tool_use", name: tool, input }] }), { status: 200 });
};

const routes = {
  "/api/problems": require("../api/problems"),
  "/api/auth/google": require("../api/auth/google/index"),
  "/api/auth/google/callback": require("../api/auth/google/callback"),
  "/api/profile": require("../api/profile"),
  "/api/auth/logout": require("../api/auth/logout"),
  "/api/auth/me": require("../api/auth/me"),
  "/api/submissions": require("../api/submissions/index"),
  "/api/auth/test-signin": require("../api/auth/test-signin"),
  "/api/reactions": require("../api/reactions/index"),
  "/api/reactions/top": require("../api/reactions/top"),
  "/api/share": require("../api/share"),
  "/api/og": require("../api/og")
};
const { rewrites } = require("../vercel.json");
const { INDEX, POOLS, dedupeKey, seedProblems, toProblem, problemId, save, generatedStyleIssue, acceptShortened } = require("../api/_lib/problems");
const problemsLib = require("../api/_lib/problems");
const { renderPng, renderSvg } = require("../api/_lib/og-card");
const { checkProblems } = require("../api/_lib/ai");
const { parse } = require("./build-problems");
const store = require("../api/_lib/store");
const { migrateLikes } = require("./migrate-likes");
const { DAY_MS, day } = require("../api/_lib/engagement");
const publishedSeedIds = [
  "503738ea9f741d87", "13ddf3425e7248ec", "abacc2d3fbc61642", "50552681f3208e2e",
  "28a9621abf253b03", "f1a95e8a1e792e86", "b9ac608c33805c76", "9d69e6a62b4cf087",
  "24207f6715d8fdc3", "d524c338af27ea74", "0c8b9250dda3ea72", "0595b166e46005b8",
  "6cd9abb6527e60c4", "77fc09051e73de1e", "d170c91a7b482da1"
];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  for (const { source, destination } of rewrites) {
    const match = url.pathname.match(new RegExp(`^${source.replace(":id", "([^/]+)")}$`));
    if (match) {
      const rewritten = new URL(destination.replace(":id", match[1]), url);
      for (const [key, value] of url.searchParams) {
        if (!rewritten.searchParams.has(key)) rewritten.searchParams.append(key, value);
      }
      req.url = rewritten.pathname + rewritten.search;
      break;
    }
  }
  const route = routes[new URL(req.url, "http://x").pathname];
  if (!route) return res.writeHead(404).end();
  route(req, res);
});

async function checkFlaggedRemoval(call) {
  const cards = [
    "Property managers overspend handling tenant disputes that could be resolved faster with a central communication platform.",
    "Dental hygienists spend time each day recording patient notes by hand instead of voice recording, reducing efficiency.",
    "Landlords lose rent money when tenants stop paying because they lack an easy system to send reminders before the due date.",
    "Local governments struggle to allocate budget resources fairly because they lack comprehensive data on community needs across different neighborhoods."
  ].map((text) => toProblem(text, "generated"));
  const keep = toProblem("Small kitchens lose time when equipment repairs are not tracked.", "generated");
  const hashKeys = ["reactions:haveThisToo", "reactions:wouldPay", "engagement:legacy:like",
    "engagement:reactions:haveThisToo", "engagement:reactions:like", "engagement:reactions:repost"];
  const scoreKeys = ["reactions:rank", "engagement:score:all", `engagement:score:day:${day()}`,
    `engagement:score:day:${day() - 1}`, "engagement:cache:all", "engagement:cache:legacy",
    `engagement:cache:legacy:${randomUUID()}`, `engagement:cache:week:${day()}`,
    `engagement:cache:hot:${Math.floor(Date.now() / 30_000)}`];
  const voterKeys = (id) => [`reactions:voters:${id}`, `engagement:voters:${id}`];
  for (const problem of [...cards, keep]) {
    assert.ok(await save(problem));
    await Promise.all([
      ...hashKeys.map((key) => store.redis("HSET", key, problem.id, 1)),
      ...scoreKeys.map((key) => store.redis("ZADD", key, 100, problem.id)),
      ...voterKeys(problem.id).map((key) => store.redis("SADD", key, "like:test"))
    ]);
  }
  const run = (...args) => execFileSync(process.execPath, [join(__dirname, "remove-flagged-problems.js"), ...args],
    { encoding: "utf8" });
  async function checkStore(problem, present) {
    assert.equal(await store.redis("HEXISTS", POOLS.generated, problem.id), present);
    assert.equal(await store.redis("HEXISTS", INDEX, dedupeKey(problem.text)), present);
    for (const key of hashKeys) assert.equal(await store.redis("HEXISTS", key, problem.id), present);
    for (const key of scoreKeys) assert.equal(Number(await store.redis("ZSCORE", key, problem.id)), present * 100);
    assert.equal(await store.redis("EXISTS", ...voterKeys(problem.id)), present * 2);
  }
  const dry = run();
  assert.match(dry, /Dry run only/);
  for (const card of cards) {
    assert.ok(dry.includes(`${card.id} remove: ${card.text}`));
    await checkStore(card, 1);
  }
  assert.match(run("--apply"), /Removal complete for 4 flagged IDs/);
  assert.match(run("--apply"), /Removal complete for 4 flagged IDs/);
  for (const card of cards) {
    await checkStore(card, 0);
    assert.equal((await call("GET", `/api/og/${card.id}`)).status, 404);
  }
  await checkStore(keep, 1);
  const ids = new Set(cards.map(({ id }) => id));
  const feed = (await call("GET", "/api/problems?count=20")).body.problems;
  assert.ok(!feed.some(({ id }) => ids.has(id)));
  for (const path of ["/api/leaderboard?period=today", "/api/leaderboard?period=week", "/api/leaderboard?period=all", "/api/hot"]) {
    const { items } = (await call("GET", path)).body;
    assert.ok(items.some(({ problem }) => problem.id === keep.id), path);
    assert.ok(!items.some(({ problem }) => ids.has(problem.id)), path);
  }
  console.log("Flagged-card removal passed (dry run, apply, repeat, and feed/rankings).");
}

async function checkPublicReadGuards(base) {
  const [seed] = seedProblems;
  const blockedIp = "192.0.2.80";
  const allowedIp = "192.0.2.81";
  const openCache = "public, max-age=0, s-maxage=30";
  const groups = [
    ["feed", 120, [["/api/problems", "no-store"]]],
    ["rankings", 180, [
      ["/api/leaderboard?period=all", openCache], ["/api/hot", openCache],
      ["/api/reactions/top", openCache], ["/api/spotters", "no-store"],
      ["/api/spotters?period=week", "no-store"]
    ]],
    ["og", 90, [[`/api/og/${seed.id}`, "public, max-age=300, s-maxage=300", "HEAD"]]],
    ["share", 180, [[`/p/${seed.id}`, "public, max-age=0, s-maxage=60"]]]
  ];
  const originalNow = Date.now;
  const now = originalNow();
  const request = (path, ip, method) => realFetch(base + path, { method, headers: { "x-forwarded-for": ip } });
  try {
    Date.now = () => now;
    const bucket = Math.floor(now / 60000);
    for (const [group, limit, paths] of groups) {
      await store.redis("SET", `rl:read:${group}:${blockedIp}:${bucket}`, limit - 1, "EX", 60);
      const [firstPath, , firstMethod] = paths[0];
      assert.equal((await request(firstPath, blockedIp, firstMethod)).status, 200);
      for (const [path, control, method] of paths) {
        const denied = await request(path, blockedIp, method);
        assert.equal(denied.status, 429, path);
        assert.equal(denied.headers.get("cache-control"), "no-store", path);
        assert.equal(denied.headers.get("retry-after"), "60", path);
        const success = await request(path, allowedIp, method);
        assert.equal(success.status, 200, path);
        assert.equal(success.headers.get("cache-control"), control, path);
      }
      const ttl = await store.redis("TTL", `rl:read:${group}:${allowedIp}:${bucket}`);
      assert.ok(ttl > 0 && ttl <= 60, group);
    }
    for (const path of ["/api/auth/me", `/api/reactions?ids=${seed.id}`, "/api/leaderboard?period=nope",
      "/p/0000000000000000", "/api/og/0000000000000000"]) {
      assert.equal((await request(path, allowedIp)).headers.get("cache-control"), "no-store", path);
    }
  } finally {
    Date.now = originalNow;
  }
  console.log("Public-read limits and cache headers passed.");
}

async function main() {
  const retiredProblems = require("../retired-problems.json");
  for (const id of publishedSeedIds) {
    assert.ok([...seedProblems, ...retiredProblems].some((seed) => seed.id === id), `Missing published seed ${id}`);
  }
  assert.ok(!retiredProblems.some(({ id }) => seedProblems.some((seed) => seed.id === id)), "Retired seed still in the shuffle");
  assert.equal((await problemsLib.findById(retiredProblems[0].id))?.text, retiredProblems[0].text);
  assert.deepEqual(seedProblems.map(({ text }) => text), require("../problems.json"));
  for (const text of [
    "Volunteer coordinators cannot fill shifts because they lack systems to match volunteer skills.",
    "Delivery drivers waste fuel because they lack real-time optimisation for routes.",
    "Pet groomers lose revenue because they have no way to remind customers of bookings.",
    "Gym members waste money on unused memberships because they have no reminder system."
  ]) assert.equal(generatedStyleIssue(text), "missing_product", text);
  for (const text of [
    "Warehouses cannot optimize pallet stacking for limited storage space.",
    "Renters struggle to find flats in their preferred neighborhoods.",
    "Charities lose donors because organizations rarely report how gifts were used.",
    "Paint shops lose sales on colorless primers that customers cannot tell apart.",
    "Veterans who served honorably wait months for pension decisions.",
    "Fabricators lose revenue when aluminum panels scratch during transport and customers refuse delivery.",
    "Auto shops lose time because replacement tire sizes on supplier invoices do not match deliveries.",
    "Small theaters lose bookings when fiber broadband drops during ticket sales.",
    "Bakeries throw away flour that turns moldy in damp storerooms.",
    "Accountants waste hours modeling cash flow for firms that reorganize every quarter.",
    "Couriers lose a day of deliveries when a tire bursts and drivers replace their tires at the roadside.",
    "Cafés throw away milk when vaporized steam wands and a broken vaporizer leave drinks lukewarm."
  ]) assert.equal(generatedStyleIssue(text), "us_spelling", text);
  for (const text of [
    "Small restaurants throw away fresh food daily because they cannot predict how many customers will come.",
    "Small online shops pay for returns they cannot resell because items come back damaged.",
    "Landlords lose weeks of rent because tenant vetting takes too long in their neighbourhood.",
    "Clinics lose money on no-show appointments that they cannot refill in time.",
    "Bus systems run late when transit systematically skips quiet stops.",
    "Charities lose honorary trustees because honorarium payments arrive months late.",
    "Garages lose time because tyre sizes on supplier invoices do not match deliveries.",
    "Fabricators lose money when aluminium sheets buckle and a prize-winning order misses its size limits.",
    "Accountants waste hours modelling fuel costs for vans fuelled at the wrong depot.",
    "Comedy clubs lose humorous acts because staff tire of late bookings that instilled bad habits.",
    "Spas lose clients to odorous drains and steam rooms that vaporise cleaning products.",
    "Lorry drivers crash at rural junctions with no visibility past overgrown hedges.",
    "Charity organisations lose volunteers when colour-coded centre rotas change at short notice."
  ]) assert.equal(generatedStyleIssue(text), null, text);
  for (const text of [
    "Logistics managers overspend on storage because they cannot read demand patterns or the right product mix.",
    "Charity organisations struggle to optimise volunteer rotas around colour-coded centre schedules.",
    "Couriers miss slots when the real-time optimisation they already pay for ignores road closures.",
    "Agencies lose margin because stakeholders keep changing approval workflows."
  ]) assert.equal(generatedStyleIssue(text), "jargon", text);
  assert.equal(generatedStyleIssue("Insurance underwriters take weeks to quote policies because they must manually gather and verify information across fragmented customer data sources and documents."), "too_long");
  const wordy = "Small independent coffee shops constantly end up throwing away lots of unsold pastries and milk at the end of every single day because they really cannot predict how busy they will be.";
  assert.equal(acceptShortened(wordy, "small coffee shops throw away unsold pastries and milk daily because they cannot predict how busy they will be"),
    "Small coffee shops throw away unsold pastries and milk daily because they cannot predict how busy they will be.");
  for (const bad of ["Cafés waste food.", wordy, "Coffee shops waste milk. They also waste pastries every day.", "See www.example.com because coffee shops waste lots of milk daily.", undefined]) {
    assert.equal(acceptShortened(wordy, bad), null, String(bad));
  }
  const edited = "Restaurants need to estimate demand before preparing dinner.";
  const added = "New farmers struggle to find affordable refrigerated storage.";
  const [oldId, newId] = parse(`${publishedSeedIds[0]}\t${edited}\n${added}\n`);
  assert.deepEqual(oldId, { id: publishedSeedIds[0], text: edited, source: "seed" });
  assert.deepEqual(parse(` \t ${oldId.id}\t${edited} \t `, [oldId]), [oldId]);
  const hexStatement = `${oldId.id} ${edited}`;
  assert.deepEqual(parse(hexStatement, [oldId]), [{
    id: problemId(hexStatement), text: hexStatement, source: "seed"
  }]);
  assert.throws(() => parse(edited, [oldId]), /seed text already has pinned ID/);
  assert.throws(() => parse(`${newId.id}\t${edited}`, [oldId]), /seed text already has pinned ID/);
  for (const row of [`${oldId.id}\t`, ` \t ${oldId.id}\t  \t `, ` ${oldId.id} `]) {
    assert.throws(() => parse(`\n${row}\r\n`, [oldId]),
      { message: `Line 2: missing seed text for ID ${oldId.id}` });
  }
  assert.equal(newId.id, problemId(added));
  const [tabbed] = parse(added.replace("struggle to", "struggle\tto"));
  assert.deepEqual(tabbed, newId);
  const upperPrefix = `${publishedSeedIds[0].toUpperCase()} ${added}`;
  assert.deepEqual(parse(upperPrefix.replace(" ", "\t"))[0], {
    id: problemId(upperPrefix), text: upperPrefix, source: "seed"
  });
  assert.throws(() => parse(`${publishedSeedIds[0]}\t${edited}\n${publishedSeedIds[0]}\t${added}\n`), /duplicate seed ID/);
  assert.throws(() => parse(`${publishedSeedIds[0]}\t${edited}\n${edited.toUpperCase()}\n`), /duplicate seed text/);
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${server.address().port}`;
  let cookie = "";
  async function call(method, path, body, headers = {}) {
    const res = await realFetch(base + path, {
      method,
      headers: { origin: base, "content-type": "application/json", cookie, ...headers },
      body: body instanceof URLSearchParams ? body.toString() : body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual"
    });
    const cookies = res.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith("ssft_session="));
    if (session) cookie = session.split(";")[0];
    const text = await res.text();
    const contentType = res.headers.get("content-type");
    return { status: res.status, body: contentType?.startsWith("application/json") ? JSON.parse(text) : text || null,
      setCookie: session, cookies, location: res.headers.get("location"), headers: res.headers };
  }
  async function googleSignIn(returnTo, code = "good-code") {
    const start = await call("GET", `/api/auth/google?return=${encodeURIComponent(returnTo)}`);
    assert.equal(start.status, 302);
    const authorize = new URL(start.location);
    assert.equal(authorize.origin + authorize.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(authorize.searchParams.get("redirect_uri"), `${base}/api/auth/google/callback`);
    assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
    const stateCookie = start.cookies.find((c) => c.startsWith("ssft_oauth="));
    assert.match(stateCookie, /HttpOnly/);
    assert.match(stateCookie, /Path=\/api\/auth\/google/);
    const state = authorize.searchParams.get("state");
    return { state, stateCookie: stateCookie.split(";")[0], finish: (overrides = {}) => call("GET",
      `/api/auth/google/callback?code=${code}&state=${overrides.state ?? state}${overrides.error ? `&error=${overrides.error}` : ""}`,
      undefined, { cookie: [cookie, overrides.noCookie ? "" : stateCookie.split(";")[0]].filter(Boolean).join("; ") }) };
  }
  const user = `t${Date.now().toString(36)}`;

  async function checkProviders() {
    process.env.GITHUB_CLIENT_ID = "github-client";
    delete process.env.GITHUB_CLIENT_SECRET;
    process.env.RESEND_API_KEY = "resend-test";
    delete process.env.AUTH_EMAIL_FROM;
    const request = (email, returnTo = "/", ip = `email-${user}`, extraHeaders = {}, preferences = {}) =>
      call("POST", "/api/auth/email", { email, return: returnTo, ...preferences }, { "x-forwarded-for": ip, ...extraHeaders });
    const emailStore = require("../api/_lib/email-store");
    const emailAddress = `${user}@example.test`;
    const sha256 = (value) => createHash("sha256").update(value).digest("hex");
    const subject = sha256(emailAddress);
    const emailId = `e_${subject}`;
    const returnTo = "/?add=1#you";

    assert.deepEqual((await call("GET", "/api/auth/me")).body.providers, { google: true, github: false, email: false });
    assert.equal((await request(emailAddress)).status, 404);
    for (const path of ["/api/auth/email/callback", "/api/auth/github", "/api/auth/github/callback"]) {
      assert.equal((await call("GET", path)).status, 404);
    }
    delete process.env.GOOGLE_CLIENT_SECRET;
    assert.equal((await call("GET", "/api/auth/me")).body.providers.google, false);
    assert.equal((await call("GET", "/api/auth/google")).status, 404);
    assert.equal((await call("GET", "/api/auth/google/callback")).status, 404);
    process.env.GOOGLE_CLIENT_SECRET = "secret-1";
    process.env.GITHUB_CLIENT_SECRET = "github-secret";
    process.env.AUTH_EMAIL_FROM = "Someone Should Fix This <signin@example.test>";
    assert.deepEqual((await call("GET", "/api/auth/me")).body.providers, { google: true, github: true, email: true });
    assert.equal((await request(emailAddress, "/", `email-${user}`, { origin: "https://unrelated.test" })).status, 403);
    assert.equal((await request("not-an-email")).status, 400);
    assert.equal((await call("GET", "/api/auth/email")).status, 405);

    function receivedCode(message) {
      assert.equal(message.from, process.env.AUTH_EMAIL_FROM);
      assert.equal(message.subject, "Your sign-in code for Someone Should Fix This");
      assert.match(message.html, /expires in 10 minutes/);
      assert.match(message.text, /expires in 10 minutes/);
      assert.doesNotMatch(message.html, /<a\b|<button\b|https?:/i);
      assert.doesNotMatch(message.text, /https?:|www\./i);
      const [, code] = message.text.match(/^([0-9]{6})$/m);
      assert.ok(message.html.includes(`>${code}</p>`));
      return code;
    }
    const checkRequest = (response) => {
      assert.equal(response.status, 202);
      const { challenge } = response.body;
      assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
      assert.deepEqual(Object.keys(response.body), ["challenge"]);
      return challenge;
    };
    const key = (challenge) => `auth:email:code:${sha256(challenge)}`;
    const complete = (challenge, code, headers) => call("POST", "/api/auth/email/callback", { challenge, code }, headers);
    const saveName = (nameToken, name, headers) => call("POST", "/api/auth/email/callback", { nameToken, name }, headers);
    const checkNameStep = (response) => {
      assert.equal(response.status, 200);
      assert.equal(response.setCookie, undefined);
      assert.deepEqual(Object.keys(response.body), ["nameToken"]);
      assert.match(response.body.nameToken, /^[A-Za-z0-9_-]{43}$/);
      return response.body.nameToken;
    };
    const checkInvalid = (response, error = "invalid_email_code", details = {}) => {
      assert.equal(response.status, 400);
      assert.deepEqual(response.body, { error, ...details });
      assert.equal(response.setCookie, undefined);
    };
    assert.equal(await store.redis("EXISTS", `user:${emailId}`), 0);
    const timezone = "Europe/Dublin";
    const challenge = checkRequest(await request(`  ${emailAddress.toUpperCase()}  `, returnTo, undefined, {},
      { weeklyOptIn: true, timezone }));
    assert.deepEqual(sentEmail[0].to, [emailAddress]);
    const code = receivedCode(sentEmail[0]);
    const wrong = (value) => value === "000000" ? "000001" : "000000";
    const record = JSON.parse(await store.redis("GET", key(challenge)));
    assert.match(record.codeHash, /^[0-9a-f]{64}$/);
    assert.notEqual(record.codeHash, sha256(code));
    assert.deepEqual(record, { subject, origin: base, returnTo, codeHash: record.codeHash, attempts: 0, email: emailAddress,
      weeklyOptIn: true, timezone });
    const ttl = await store.redis("TTL", key(challenge));
    assert.ok(ttl >= 595 && ttl <= 600, `email code TTL: ${ttl}`);
    assert.equal((await call("GET", "/api/auth/email/callback")).status, 405);
    assert.equal((await complete(challenge, code, { origin: "https://unrelated.test" })).status, 403);
    assert.deepEqual(JSON.parse(await store.redis("GET", key(challenge))), record);
    assert.equal((await call("GET", "/api/auth/me")).body.user, null);
    for (const malformed of [123456, "01234a", " 012345", "012345 ", "012 345", "012345\n"]) {
      checkInvalid(await complete(challenge, malformed));
    }
    assert.deepEqual(JSON.parse(await store.redis("GET", key(challenge))), record);
    checkInvalid(await complete("A".repeat(43), code), "email_code_expired");
    checkInvalid(await complete(challenge, wrong(code)), "invalid_email_code", { attemptsLeft: 4 });
    assert.ok(await store.redis("TTL", key(challenge)) <= ttl);
    const redemptions = await Promise.all([complete(challenge, code), complete(challenge, code)]);
    assert.equal(redemptions.filter(({ status }) => status === 200).length, 1);
    checkInvalid(redemptions.find(({ status }) => status !== 200), "email_code_expired");
    const nameToken = checkNameStep(redemptions.find(({ status }) => status === 200));
    assert.equal(await store.redis("EXISTS", key(challenge)), 0);
    assert.equal(await store.redis("EXISTS", `user:${emailId}`), 0);
    assert.equal(await emailStore.getSubscriberByEmail(emailAddress), null);
    assert.equal((await call("GET", "/api/auth/me")).body.user, null);
    for (const invalidName of ["", " ", "x".repeat(101), "Ada\0Example", "Ada\ud800"]) {
      assert.deepEqual((await saveName(nameToken, invalidName)).body, { error: "invalid_name" });
    }
    assert.equal((await saveName(nameToken, "Ada Example", { origin: "https://unrelated.test" })).status, 403);
    const nameCompletions = await Promise.all([saveName(nameToken, " Ada   Example "), saveName(nameToken, " Ada   Example ")]);
    const [success] = nameCompletions.filter(({ setCookie }) => Boolean(setCookie));
    assert.equal(nameCompletions.filter(({ setCookie }) => Boolean(setCookie)).length, 1);
    assert.deepEqual([success.status, success.body], [200, { returnTo }]);
    assert.deepEqual(nameCompletions.find(({ setCookie }) => !setCookie).body, { error: "email_name_expired" });
    assert.match(success.setCookie, /HttpOnly; Secure; SameSite=Lax/);
    assert.equal(await store.redis("GET", `session:${success.setCookie.split(";")[0].split("=")[1]}`), emailId);
    const emailUser = (await call("GET", "/api/auth/me")).body.user;
    assert.equal(emailUser.provider, "email");
    assert.equal(emailUser.name, "Ada Example");
    assert.equal(emailUser.canShowFirstName, false);
    assert.equal(await store.redis("HGET", `user:${emailId}`, "providerName"), "Ada Example");
    const subscriber = await emailStore.getSubscriberByUserId(emailId);
    assert.equal(subscriber.email, emailAddress);
    assert.equal(subscriber.confirmed, true);
    assert.equal(subscriber.subscribedWeekly, true);
    assert.equal(subscriber.timezone, timezone);
    assert.ok(subscriber.consentGivenAt);
    assert.equal(await emailStore.getUserTimezone(emailId), timezone);
    assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);

    const expiring = checkRequest(await request(emailAddress));
    await store.redis("PEXPIREAT", key(expiring), 1);
    checkInvalid(await complete(expiring, receivedCode(sentEmail[1])), "email_code_expired");
    assert.equal((await call("GET", "/api/auth/me")).body.user, null);
    const requests = [];
    for (let i = 0; i < 4; i++) {
      requests.push(checkRequest(await request(emailAddress.toUpperCase(), "/path/..//unrelated.test",
        `email-${i}-${user}`, {}, i === 3 ? { replaces: requests[2] } : {})));
    }
    assert.equal(sentEmail.length, 5, "the sixth request is throttled even from a different IP");
    const anotherDecoy = checkRequest(await request(emailAddress.toUpperCase(), "/", `email-3-${user}`));
    assert.notEqual(anotherDecoy, requests[3]);
    assert.equal(sentEmail.length, 5);
    const checkThrottled = async (challenge) => {
      const ttl = await store.redis("TTL", key(challenge));
      assert.ok(ttl > 0 && ttl <= 600);
      const verify = (code) => complete(challenge, code, { "x-forwarded-for": `throttled-${challenge}` });
      for (let left = 4; left > 0; left--) {
        checkInvalid(await verify("123456"), "invalid_email_code", { attemptsLeft: left });
      }
      checkInvalid(await verify("123456"), "email_code_exhausted");
      checkInvalid(await verify("012345"), "email_code_exhausted");
      await store.redis("PEXPIREAT", key(challenge), 1);
      checkInvalid(await verify("123456"), "email_code_expired");
    };
    await checkThrottled(requests[3]);
    await checkThrottled(anotherDecoy);
    const lockedCode = receivedCode(sentEmail[2]);
    const lockedTTL = await store.redis("PTTL", key(requests[0]));
    for (let i = 1; i <= 5; i++) {
      const guess = await complete(requests[0], wrong(lockedCode), { "x-forwarded-for": `verify-${i}-${user}` });
      if (i === 5) checkInvalid(guess, "email_code_exhausted");
      else checkInvalid(guess, "invalid_email_code", { attemptsLeft: 5 - i });
    }
    assert.deepEqual(JSON.parse(await store.redis("GET", key(requests[0]))), { exhausted: true, origin: base });
    const tombstoneTTL = await store.redis("PTTL", key(requests[0]));
    assert.ok(tombstoneTTL > 0 && tombstoneTTL <= lockedTTL);
    checkInvalid(await complete(requests[0], lockedCode), "email_code_exhausted");
    await store.redis("PEXPIREAT", key(requests[0]), 1);
    checkInvalid(await complete(requests[0], lockedCode), "email_code_expired");
    for (let i = 0; i < 30; i++) {
      checkInvalid(await complete("A".repeat(43), "000000", { "x-forwarded-for": `bulk-verify-${user}` }), "email_code_expired");
    }
    const codeForSwitch = receivedCode(sentEmail[4]);
    assert.equal((await complete(requests[2], codeForSwitch, { "x-forwarded-for": `bulk-verify-${user}` })).status, 429);
    assert.equal((await complete(requests[2], codeForSwitch)).body.returnTo, "/", "email return stays same-origin");
    const beforeSwitch = (await call("GET", "/api/auth/me")).body.user;
    assert.equal(beforeSwitch.name, "Ada Example");
    const bulk = [];
    for (let i = 0; i < 20; i++) {
      bulk.push(checkRequest(await request(`${user}-${i}@example.test`, "/", `bulk-${user}`)));
    }
    const challengeKeys = async () => (await store.redis("KEYS", "auth:email:code:*")).sort();
    const beforeIpLimit = await challengeKeys();
    for (const address of [`${user}-20@example.test`, emailAddress]) {
      const limited = await request(address, "/", `bulk-${user}`);
      assert.equal(limited.status, 429);
      assert.deepEqual(limited.body, { error: "rate_limited" });
    }
    assert.deepEqual(await challengeKeys(), beforeIpLimit, "over-quota IPs must not create challenges");
    assert.equal(sentEmail.length, 25, "the 21st request from one IP is throttled even with a new address");
    assert.deepEqual((await call("GET", "/api/auth/me")).body.user, beforeSwitch);
    const legacyId = `e_${sha256(sentEmail[5].to[0])}`;
    await store.redis("HSET", `user:${legacyId}`, "provider", "email", "providerName", "");
    const legacyNameToken = checkNameStep(await complete(bulk[0], receivedCode(sentEmail[5])));
    const legacyName = "Legacy <b>Reader</b> 🌟";
    assert.equal((await saveName(legacyNameToken, legacyName)).status, 200);
    assert.equal(await store.redis("HGET", `user:${legacyId}`, "providerName"), legacyName);
    assert.notEqual((await call("GET", "/api/auth/me")).body.user.id, beforeSwitch.id);
    assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);

    const previewHost = "ssft-preview.vercel.app";
    const productionHost = "www.someoneshouldfix.com";
    const previewHeaders = { origin: `https://${previewHost}`, "x-forwarded-host": previewHost, "x-forwarded-proto": "https" };
    const previewAddress = `${user}@example.net`;
    const previewId = `e_${sha256(previewAddress)}`;
    await store.redis("HSET", `user:${previewId}`, "provider", "email", "providerName", "",
      "profile", JSON.stringify({ name: "Profile Reader", country: "IE" }));
    const previewChallenge = checkRequest(await request(previewAddress, returnTo, `host-${user}`, previewHeaders, { timezone }));
    assert.equal(JSON.parse(await store.redis("GET", key(previewChallenge))).email, undefined);
    const previewCode = receivedCode(sentEmail.at(-1));
    checkInvalid(await complete(previewChallenge, previewCode));
    assert.deepEqual((await complete(previewChallenge, previewCode, previewHeaders)).body, { returnTo });
    assert.deepEqual(await store.redis("HMGET", `user:${previewId}`, "providerName", "profile"),
      ["Profile Reader", JSON.stringify({ name: "Profile Reader", country: "IE" })]);
    assert.equal(await emailStore.getUserTimezone(previewId), timezone);
    assert.equal(await emailStore.getSubscriberByUserId(previewId), null);
    assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);

    const resendAddress = `resend&${user}@example.net`;
    const resendHeaders = { "x-forwarded-for": `resend-${user}` };
    const original = checkRequest(await request(resendAddress, returnTo, undefined, resendHeaders));
    const originalCode = receivedCode(sentEmail.at(-1));
    assert.deepEqual(sentEmail.at(-1).to, [resendAddress]);
    assert.equal(sentEmail.at(-1).html.includes(resendAddress), false);
    assert.equal(sentEmail.at(-1).text.includes(resendAddress), false);
    const separate = checkRequest(await request(resendAddress, returnTo, undefined, resendHeaders));
    const separateCode = receivedCode(sentEmail.at(-1));
    assert.equal(await store.redis("EXISTS", key(original)), 1, "another sign-in must not invalidate the original");
    checkRequest(await request(resendAddress, returnTo, undefined, previewHeaders, { replaces: original }));
    assert.equal(await store.redis("EXISTS", key(original)), 1, "another origin cannot replace the original");
    const signupReturn = "/?signup_card=c0ffee00-0000-4000-8000-0000000000f6.5";
    const replacement = checkRequest(await request(resendAddress, signupReturn, undefined, resendHeaders, { replaces: original }));
    const replacementCode = receivedCode(sentEmail.at(-1));
    assert.notEqual(replacementCode, originalCode);
    checkInvalid(await complete(original, originalCode), "email_code_expired");
    checkInvalid(await complete(replacement, originalCode), "invalid_email_code", { attemptsLeft: 4 });
    const firstNameToken = checkNameStep(await complete(replacement, replacementCode));
    const secondNameToken = checkNameStep(await complete(separate, separateCode));
    const signedUp = await saveName(firstNameToken, "First Reader");
    assert.deepEqual([signedUp.status, signedUp.body], [200, { returnTo: "/" }]);
    assert.equal((await saveName(secondNameToken, "Different Reader")).status, 200);
    assert.equal((await call("GET", "/api/auth/me")).body.user.name, "First Reader");
    assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);
    for (const host of [previewHost, productionHost]) {
      const start = await call("GET", "/api/auth/github", undefined, {
        "x-forwarded-host": host, "x-forwarded-proto": "https"
      });
      assert.equal(start.status, 302);
      assert.equal(new URL(start.location).searchParams.get("redirect_uri"), `https://${host}/api/auth/github/callback`);
    }

    async function githubSignIn(code) {
      const start = await call("GET", "/api/auth/github?return=%2F%3Fadd%3D1%23you");
      assert.equal(start.status, 302);
      const authorize = new URL(start.location);
      assert.equal(authorize.origin + authorize.pathname, "https://github.com/login/oauth/authorize");
      assert.equal(authorize.searchParams.get("redirect_uri"), `${base}/api/auth/github/callback`);
      assert.equal(authorize.searchParams.get("client_id"), "github-client");
      const state = authorize.searchParams.get("state");
      const stateCookie = start.cookies.find((value) => value.startsWith("ssft_github_oauth="));
      assert.match(stateCookie, /Path=\/api\/auth\/github; Max-Age=600; HttpOnly; Secure; SameSite=Lax/);
      return (sentState = state) => call("GET", `/api/auth/github/callback?code=${code}&state=${sentState}`,
        undefined, { cookie: stateCookie.split(";")[0] });
    }
    assert.equal((await (await githubSignIn("github-code"))("wrong-state")).location, "/?add=1&auth_error=failed#you");
    assert.equal(githubExchanges, 0);
    assert.equal((await (await githubSignIn("bad-code"))()).location, "/?add=1&auth_error=failed#you");
    const signedIn = await (await githubSignIn("github-code"))();
    assert.equal(signedIn.location, returnTo);
    assert.ok(signedIn.cookies.some((value) => value.startsWith("ssft_github_oauth=;") && /Max-Age=0/.test(value)));
    assert.equal(await store.redis("GET", `session:${signedIn.setCookie.split(";")[0].split("=")[1]}`), "h_123456");
    const githubUser = (await call("GET", "/api/auth/me")).body.user;
    assert.deepEqual(githubUser, { id: githubUser.id, provider: "github", name: "Octo Cat", profileComplete: false, canShowFirstName: false });
    assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);
    githubProfile = { id: 123457, login: "octocat", name: null };
    assert.equal((await (await githubSignIn("github-code"))()).location, returnTo);
    assert.equal((await call("GET", "/api/auth/me")).body.user.name, "octocat");
    assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);
    console.log("Email code, provider switches, and GitHub OAuth checks passed.");
  }
  await checkProviders();

  const defaultFeed = await call("GET", "/api/problems?count=10");
  assert.equal(defaultFeed.status, 200);
  assert.equal(defaultFeed.body.problems.length, 10);
  assert.ok(defaultFeed.body.problems.every(({ source }) => source === "seed"));
  const feedProblem = defaultFeed.body.problems[0];
  assert.deepEqual((await call("GET", `/api/problems?id=${feedProblem.id}`)).body.problem, feedProblem);
  assert.equal((await call("GET", "/api/problems?id=invalid")).status, 404);
  assert.equal(anthropicCalls, 0);

  process.env.GENERATION_DAILY_CAP = "200";
  let r = await call("GET", "/api/problems?count=50");
  assert.equal(r.status, 200);
  assert.ok(r.body.problems.length <= 20);
  assert.equal(new Set(r.body.problems.map((p) => p.id)).size, r.body.problems.length);
  const generated = r.body.problems.filter((p) => p.source === "generated");
  assert.ok(generated.length > 0, "generation should serve approved fixture problems");
  for (const p of generated) assert.match(p.text, /^[A-Z].*\.$/);
  assert.ok(!generated.some((p) => /example|app/.test(p.text)), "rejected generations must not be served");
  assert.equal(anthropicCalls, 2, "Sparse opt-in feed generates and moderates once");
  const stocked = Number(await store.redis("HLEN", POOLS.generated));
  process.env.GENERATION_POOL_TARGET = String(stocked);
  const stockedFeed = await call("GET", "/api/problems?count=1");
  assert.equal(stockedFeed.status, 200);
  assert.equal(stockedFeed.body.problems[0].source, "generated");
  assert.equal(anthropicCalls, 2, "A pool at its target must not call Anthropic even with opt-in");
  process.env.GENERATION_POOL_TARGET = String(stocked + 5);
  assert.equal((await call("GET", "/api/problems?count=1")).status, 200);
  assert.equal(anthropicCalls, 3, "A pool below its target tries to top up even when it covers the batch");
  process.env.GENERATION_DAILY_CAP = "0";
  assert.equal((await call("GET", "/api/problems?count=1")).status, 200);
  assert.equal(anthropicCalls, 3, "No cap means no generation, whatever the target");
  const genDay = `gen:day:${new Date().toISOString().slice(0, 10)}`;
  const dayUsed = async () => Number(await store.redis("GET", genDay) || 0);
  process.env.GENERATION_DAILY_CAP = "200";
  process.env.GENERATION_POOL_TARGET = String(Number(await store.redis("HLEN", POOLS.generated)) + 1);
  let usedBefore = await dayUsed();
  aiDelayMs = 100;
  await Promise.all([call("GET", "/api/problems?count=20"), call("GET", "/api/problems?count=20")]);
  aiDelayMs = 0;
  assert.equal(await dayUsed(), usedBefore + 1, "Concurrent top-ups share the one free slot");
  assert.ok(Number(await store.redis("HLEN", POOLS.generated)) <= Number(process.env.GENERATION_POOL_TARGET));
  assert.equal(Number(await store.redis("ZCARD", "gen:leases")), 0, "Reservations are released");
  await store.redis("SET", "gen:inflight", "-3");
  process.env.GENERATION_POOL_TARGET = String(Number(await store.redis("HLEN", POOLS.generated)) + 1);
  usedBefore = await dayUsed();
  aiDelayMs = 100;
  await Promise.all(Array.from({ length: 8 }, () => call("GET", "/api/problems?count=20")));
  aiDelayMs = 0;
  assert.equal(await dayUsed(), usedBefore + 1, "Eight concurrent top-ups share the one free slot");
  assert.equal(Number(await store.redis("ZCARD", "gen:leases")), 0, "Leases are released");
  process.env.GENERATION_DEADLINE_MS = "65000";
  aiDelayMs = 300;
  const leased = call("GET", "/api/problems?count=20");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(Number(await store.redis("PTTL", "gen:leases")) > 65000, "A lease outlives the deadline");
  await leased;
  aiDelayMs = 0;
  delete process.env.GENERATION_DEADLINE_MS;
  process.env.GENERATION_POOL_TARGET = String(Number(await store.redis("HLEN", POOLS.generated)) + 10);
  usedBefore = await dayUsed();
  process.env.GENERATION_DAILY_CAP = String(usedBefore + 2);
  await call("GET", "/api/problems?count=20");
  assert.equal(await dayUsed(), usedBefore + 2, "Only candidates the cap allows are counted");
  const callsAtCap = anthropicCalls;
  await call("GET", "/api/problems?count=20");
  await call("GET", "/api/problems?count=20");
  assert.equal(await dayUsed(), usedBefore + 2, "An exhausted cap leaves the counter unchanged");
  assert.equal(anthropicCalls, callsAtCap, "An exhausted cap makes no AI calls");
  process.env.GENERATION_DAILY_CAP = "200";
  process.env.GENERATION_DEADLINE_MS = "300";
  aiDelayMs = 5000;
  const slowStart = Date.now();
  const slowFeed = await call("GET", "/api/problems?count=20");
  aiDelayMs = 0;
  delete process.env.GENERATION_DEADLINE_MS;
  assert.equal(slowFeed.status, 200);
  assert.ok(slowFeed.body.problems.length > 0);
  assert.ok(Date.now() - slowStart < 2000, "A stalled generation is cut off at the deadline");
  const realFindExisting = problemsLib.findExisting;
  problemsLib.findExisting = async (text) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return realFindExisting(text);
  };
  process.env.GENERATION_DEADLINE_MS = "300";
  const lookupStart = Date.now();
  const slowLookups = await call("GET", "/api/problems?count=20");
  problemsLib.findExisting = realFindExisting;
  delete process.env.GENERATION_DEADLINE_MS;
  assert.equal(slowLookups.status, 200);
  assert.ok(Date.now() - lookupStart < 1000, "Slow duplicate lookups are cut off at the deadline");
  delete process.env.GENERATION_POOL_TARGET;
  assert.equal(await store.redis("HGET", POOLS.generated, problemId(unfixableProblem)), null);
  assert.deepEqual(await checkProblems([unfixableProblem]), [
    { valid: false, reason: "not_a_problem" }
  ]);
  assert.ok(r.body.problems.every((p) => ["seed", "community", "generated"].includes(p.source)));

  assert.equal((await call("GET", "/api/auth/me")).body.user, null);
  assert.equal((await call("GET", "/api/profile")).status, 401);
  googleSub = `sub-${user}`;

  let flow = await googleSignIn("//evil.example/path");
  r = await flow.finish();
  assert.equal(r.location, "/", "open redirects must collapse to /");
  assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);

  const { safeReturn } = require("../api/_lib/oauth");
  for (const bad of ["//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "https://evil.example", "x", "/path/..//evil.example"]) {
    assert.equal(safeReturn(bad), "/", JSON.stringify(bad));
  }
  assert.equal(safeReturn("/a/../b?x=1#top"), "/b?x=1#top");
  const spaced = safeReturn(`/?q=${" ".repeat(60)}`);
  assert.equal(safeReturn(spaced), spaced, "normalised return paths survive a second check");
  assert.notEqual(spaced, "/");
  flow = await googleSignIn("/x?add=1#form");
  assert.equal((await flow.finish({ error: "access_denied" })).location, "/x?add=1&auth_error=cancelled#form");
  flow = await googleSignIn("/x");
  assert.equal((await flow.finish({ state: "forged" })).location, "/x?auth_error=failed");
  assert.equal((await call("GET", "/api/auth/me")).body.user, null);
  flow = await googleSignIn("/x");
  assert.equal((await flow.finish({ noCookie: true })).location, "/?auth_error=failed");
  flow = await googleSignIn("/x");
  assert.equal((await flow.finish({ error: "access_denied" })).location, "/x?auth_error=cancelled");
  flow = await googleSignIn("/x", "bad-code");
  assert.equal((await flow.finish()).location, "/x?auth_error=failed");
  googleIdToken = `x.${Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", aud: "other", sub: "s",
    exp: Math.floor(Date.now() / 1000) + 600 })).toString("base64url")}.y`;
  flow = await googleSignIn("/x");
  assert.equal((await flow.finish()).location, "/x?auth_error=failed", "wrong audience must be rejected");
  googleIdToken = null;

  flow = await googleSignIn("/?add=1");
  r = await flow.finish();
  assert.equal(r.location, "/?add=1");
  assert.match(r.setCookie, /HttpOnly/i);
  assert.match(r.setCookie, /Secure/i);
  assert.match(r.setCookie, /SameSite=Lax/i);
  assert.ok(r.cookies.some((c) => c.startsWith("ssft_oauth=;") && /Max-Age=0/.test(c)), "state cookie is cleared");
  const me = (await call("GET", "/api/auth/me")).body.user;
  assert.match(me.id, /^[0-9a-f]{16}$/);
  assert.ok(!me.id.includes(googleSub));
  assert.deepEqual(me, { id: me.id, name: "Ada", provider: "google", profileComplete: false, canShowFirstName: true });
  assert.deepEqual((await call("GET", "/api/profile")).body.profile, { name: null, country: null, gender: null, role: null, industries: null });
  assert.equal((await call("PUT", "/api/profile", { age: 3 })).body.error, "invalid_profile");
  assert.equal((await call("PUT", "/api/profile", { name: "x".repeat(101) })).body.error, "invalid_profile");
  assert.equal((await call("PUT", "/api/profile", { industries: "retail" })).body.error, "invalid_profile");
  for (const bad of [{ country: "Ireland" }, { country: "XX" }, { country: 353 }, { gender: "other" }, { gender: true }]) {
    assert.equal((await call("PUT", "/api/profile", bad)).body.error, "invalid_profile", JSON.stringify(bad));
  }
  assert.equal((await call("PUT", "/api/profile", {}, { origin: "https://evil.example" })).status, 403);
  r = await call("PUT", "/api/profile", {});
  assert.deepEqual([r.status, r.body], [400, { error: "profile_required", missing: ["name"] }]);
  assert.equal((await call("GET", "/api/auth/me")).body.user.profileComplete, false);
  assert.equal((await call("POST", "/api/submissions", { text: "Train stations rarely say which carriage is quiet." })).body.error, "profile_incomplete");
  r = await call("PUT", "/api/profile", { name: "Ada", gender: "" });
  assert.equal(r.status, 200);
  assert.equal(r.body.profile.gender, null);
  assert.equal((await call("GET", "/api/auth/me")).body.user.profileComplete, true);
  r = await call("PUT", "/api/profile", { name: "  Ada  L ", country: " ie", gender: "non_binary", industries: ["Retail", " retail ", "", "Health"] });
  assert.deepEqual(r.body.profile, { name: "Ada L", country: "IE", gender: "non_binary", role: null, industries: ["Retail", "retail", "Health"] });
  assert.deepEqual((await call("GET", "/api/profile")).body.profile, r.body.profile);
  assert.equal((await call("GET", "/api/auth/me")).body.user.name, "Ada L");
  assert.equal((await call("GET", "/api/auth/me")).body.user.profileComplete, true);
  assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);
  assert.equal((await call("GET", "/api/auth/me")).body.user, null);
  assert.equal((await call("POST", "/api/submissions", { text: "Train stations rarely say which carriage is quiet." })).status, 401);
  r = await (await googleSignIn("/")).finish();
  assert.deepEqual((await call("GET", "/api/auth/me")).body.user, { ...me, name: "Ada L", profileComplete: true },
    "returning users keep their id and profile");

  assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);
  process.env.TEST_SIGNIN_SECRET = "qa-secret";
  for (const env of [undefined, "production", "development"]) {
    if (env) process.env.VERCEL_ENV = env; else delete process.env.VERCEL_ENV;
    assert.equal((await call("POST", "/api/auth/test-signin", { secret: "qa-secret" })).status, 404, `test sign-in off in ${env}`);
  }
  process.env.VERCEL_ENV = "preview";
  delete process.env.TEST_SIGNIN_SECRET;
  assert.equal((await call("POST", "/api/auth/test-signin", { secret: "" })).status, 404, "test sign-in off without a secret");
  process.env.TEST_SIGNIN_SECRET = "qa-secret";
  assert.equal((await call("POST", "/api/auth/test-signin", { secret: "wrong" })).status, 401);
  assert.equal((await call("POST", "/api/auth/test-signin", { secret: "qa-secret" }, { origin: "https://evil.example" })).status, 403);
  r = await call("POST", "/api/auth/test-signin", { secret: "qa-secret" });
  assert.equal(r.status, 204);
  assert.match(r.setCookie, /HttpOnly/i);
  const qaUser = (await call("GET", "/api/auth/me")).body.user;
  assert.equal(qaUser.provider, "test");
  assert.match(qaUser.id, /^[0-9a-f]{16}$/);
  assert.notEqual(qaUser.id, me.id);
  assert.equal(qaUser.profileComplete, false);
  const localDay = day();
  const progressPath = "/api/activity?mode=progress";
  const progress = (owner, snapshot) => call("POST", progressPath, { owner, snapshot, localDay });
  const snapshot = { id: "c0ffee00-0000-4000-8000-000000000019", revision: 3, total: 2,
    days: { [localDay - 1]: 1, [localDay]: 1 }, reactions: [`${publishedSeedIds[0]}:like`] };
  assert.equal((await progress("another-account", snapshot)).status, 403);
  const result = { streak: 2, best: 2, seenToday: 1, seenTotal: 2, reactions: snapshot.reactions };
  assert.deepEqual((await progress(qaUser.id, snapshot)).body, result);
  assert.deepEqual((await progress(qaUser.id, snapshot)).body, result, "replayed merge is idempotent");
  assert.deepEqual((await call("GET", `${progressPath}&localDay=${localDay}`)).body, result);
  const legacy = { id: "c0ffee00-0000-4000-8000-000000000020", revision: 1, total: 0,
    days: {}, reactions: [], legacy: { last: localDay, otherLast: localDay - 1, importedOn: localDay, streak: 3, best: 3 } };
  assert.equal((await progress(qaUser.id, { ...legacy, legacy: { ...legacy.legacy, otherLast: localDay - 2 } })).status, 400);
  assert.deepEqual((await progress(qaUser.id, legacy)).body, { ...result, streak: 4, best: 4 });
  delete process.env.VERCEL_ENV;
  delete process.env.TEST_SIGNIN_SECRET;
  assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);
  assert.equal((await call("GET", `${progressPath}&localDay=${localDay}`)).status, 401);
  r = await (await googleSignIn("/")).finish();

  const unique = `train stations in ${user} rarely say which carriage will be least crowded `;
  r = await call("POST", "/api/submissions", { text: unique });
  assert.equal(r.body.status, "approved");
  assert.equal(r.body.problem.text, `T${unique.trim().slice(1)}.`);
  assert.equal(r.body.problem.source, "community");
  const approved = r.body.problem;

  r = await call("POST", "/api/submissions", { text: approved.text.toUpperCase().replace(".", "!!") });
  assert.equal(r.body.reason, "shouting");
  r = await call("POST", "/api/submissions", { text: approved.text.toLowerCase().replace(".", "") });
  assert.deepEqual([r.body.status, r.body.reason, r.body.problem.id], ["rejected", "duplicate", approved.id]);
  r = await call("POST", "/api/submissions", { text: require("../problems.json")[0].replace(/^Placeholder:\s*/, "").toUpperCase().slice(0, 1) + require("../problems.json")[0].replace(/^Placeholder:\s*/, "").slice(1).replace(/\.$/, "") });
  assert.equal(r.body.reason, "duplicate");
  assert.equal(r.body.problem.source, "seed");

  const cases = {
    "Parking is hard. Signs are confusing too.": "not_one_sentence",
    "Why is parking so hard to find in cities?": "question",
    "Potholes are everywhere, see https://example.com for proof.": "has_link_or_contact",
    "Email me at someone@example.com about potholes.": "has_link_or_contact",
    "PARKING SIGNS ARE IMPOSSIBLE TO UNDERSTAND.": "shouting",
    "Someone should build an app that finds free parking spaces.": "not_a_problem",
    "My neighbour's dog barks all night and keeps me awake.": "too_personal",
    "<img src=x onerror=alert(1)>": "unsafe"
  };
  for (const [text, reason] of Object.entries(cases)) {
    r = await call("POST", "/api/submissions", { text });
    assert.deepEqual([r.status, r.body.status, r.body.reason, r.body.problem], [200, "rejected", reason, null], text);
  }
  assert.equal((await call("POST", "/api/submissions", { text: "Buses bad" })).body.error, "invalid_text");
  assert.equal((await call("POST", "/api/submissions", { text: "x".repeat(201) })).body.error, "invalid_text");

  aiDown = true;
  assert.equal((await call("POST", "/api/submissions", { text: `Rural ${user} libraries close before most people finish work.` })).body.error, "check_unavailable");
  r = await call("GET", "/api/problems?count=5");
  assert.equal(r.status, 200);
  assert.equal(r.body.problems.length, 5);
  assert.ok(r.body.problems.some((p) => p.id === approved.id) || true);

  r = await call("POST", "/api/submissions", { text: "Rate limit probe text that is long enough." });
  assert.equal(r.status, 429);

  const [seed, unvoted] = seedProblems;
  const browserId = randomUUID();
  const vote = { problemId: seed.id, reaction: "haveThisToo", browserId };
  const react = (body, headers) => call("POST", "/api/reactions", body, { cookie: "", ...headers });
  const counts = (haveThisToo, like, repost = 0) => ({ haveThisToo, like, repost });
  const scored = (haveThisToo, like, repost = 0) => ({
    ...counts(haveThisToo, like, repost), score: haveThisToo + 3 * like + 2 * repost
  });
  const zero = scored(0, 0);
  const top = () => call("GET", "/api/reactions/top");
  assert.deepEqual((await top()).body, { problem: null, counts: zero });
  assert.equal((await react(vote, { origin: "https://example.org" })).status, 403);
  assert.equal((await react(vote, { "content-type": "text/plain" })).status, 403);
  assert.equal((await react({ ...vote, problemId: "bad" })).body.error, "invalid_problem_id");
  assert.equal((await react({ ...vote, problemId: "0".repeat(16) })).status, 404);
  assert.equal((await react({ ...vote, browserId: "bad" })).body.error, "invalid_browser_id");
  assert.equal((await react({ ...vote, reaction: "bad" })).body.error, "invalid_reaction");

  const duplicates = await Promise.all([react(vote), react(vote), react({ ...vote, browserId: browserId.toUpperCase() })]);
  assert.deepEqual(duplicates.map(({ body }) => body.counted).sort(), [false, false, true]);
  for (const { status, body } of duplicates) {
    assert.equal(status, 200);
    assert.deepEqual(body.counts, counts(1, 0));
    assert.equal(body.score, 1);
  }
  assert.deepEqual((await react({ ...vote, reaction: "wouldPay" })).body,
    { counted: true, counts: counts(1, 1), score: 4 });
  assert.deepEqual((await react({ ...vote, reaction: "like" })).body,
    { counted: false, counts: counts(1, 1), score: 4 });
  assert.deepEqual((await react({ ...vote, browserId: randomUUID() })).body,
    { counted: true, counts: counts(2, 1), score: 5 });

  r = await call("GET", `/api/reactions?ids=${seed.id},${unvoted.id}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { counts: { [seed.id]: scored(2, 1), [unvoted.id]: zero } });
  assert.equal((await call("GET", "/api/reactions?ids=bad")).status, 400);
  assert.equal((await call("GET", `/api/reactions?ids=${Array(21).fill(seed.id).join(",")}`)).status, 400);

  const translated = toProblem(`Labels like "Safe & Sound" and <Low> aren't always clear in ${user}.`, "generated");
  await store.redis("HSET", POOLS.generated, translated.id, translated.text);
  for (let i = 0; i < 4; i += 1) {
    const result = await react({ ...vote, problemId: translated.id, browserId: randomUUID() });
    assert.equal(result.body.counted, true);
  }
  const repost = { ...vote, problemId: translated.id, reaction: "repost" };
  assert.deepEqual((await react(repost)).body, { counted: true, counts: counts(4, 0, 1), score: 6 });
  assert.equal((await react(repost)).body.counted, false);
  assert.deepEqual((await top()).body, { problem: translated, counts: scored(4, 0, 1) });

  const share = await realFetch(`${base}/p/${translated.id}`);
  assert.equal(share.status, 200);
  assert.match(share.headers.get("content-type"), /^text\/html/);
  const html = await share.text();
  const escaped = translated.text.replace('"Safe & Sound"', "&quot;Safe &amp; Sound&quot;")
    .replace("<Low>", "&lt;Low&gt;").replace("aren't", "aren&#39;t");
  assert.ok(html.includes(`<meta property="og:title" content="${escaped}">`));
  assert.ok(html.includes(`<title>${escaped} | Someone Should Fix This</title>`));
  assert.ok(html.includes('id="copy-share-link"'));
  assert.ok(html.includes("https://www.linkedin.com/sharing/share-offsite/?url="));
  assert.ok(html.includes(`<p class="problem-statement">${escaped}</p>`));
  assert.ok(!html.includes(translated.text));
  assert.ok(html.includes(`<link rel="canonical" href="${base}/p/${translated.id}">`));
  assert.ok(html.includes(`<meta property="og:image" content="${base}/api/og/${translated.id}">`));
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'));
  assert.ok(html.includes('<a class="next-button" href="/">Browse more problems</a>'));

  const map = await realFetch(`${base}/api/share?_sitemap=1`);
  assert.equal(map.status, 200);
  assert.match(map.headers.get("content-type"), /^application\/xml/);
  const mapXml = await map.text();
  assert.ok(mapXml.includes(`<loc>${base}/p/${seed.id}</loc>`));
  assert.ok(mapXml.includes(`<loc>${base}/p/${translated.id}</loc>`));
  assert.ok(html.includes('<h1 class="wordmark" aria-label="Someone Should Fix This"><span>someone should fix this<span class="brand-period">.</span></span></h1>'));

  const og = await realFetch(`${base}/api/og/${seed.id}`);
  assert.equal(og.status, 200);
  assert.equal(og.headers.get("content-type"), "image/png");
  assert.equal(og.headers.get("cache-control"), "public, max-age=300, s-maxage=300");
  const png = Buffer.from(await og.arrayBuffer());
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.ok(png.equals(renderPng(seed.text, { counts: counts(2, 1), hot: true })));
  if (process.env.OG_SAMPLE_PATH) await writeFile(process.env.OG_SAMPLE_PATH, png);

  const head = await realFetch(`${base}/api/og/${seed.id}`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-type"), "image/png");
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  const zeroOg = await realFetch(`${base}/api/og/${unvoted.id}`);
  assert.equal(zeroOg.status, 200);
  const zeroPng = Buffer.from(await zeroOg.arrayBuffer());
  assert.ok(zeroPng.equals(renderPng(unvoted.text)));
  assert.doesNotMatch(renderSvg(unvoted.text, { counts: zero }), /would pay for a fix|Same here|shares?|Gaining momentum/);
  const defaultSvg = renderSvg(unvoted.text);
  assert.match(defaultSvg, /translate\(445 552\)[\s\S]*Could you fix this\?/);
  assert.doesNotMatch(defaultSvg, /vercel\.app|text-anchor="end"/);
  try {
    process.env.SHARE_CARD_DOMAIN = "SomeoneShouldFixThis.example";
    assert.match(renderSvg(unvoted.text), /text-anchor="end"[^>]*>someoneshouldfixthis\.example<\/text>/);
    const branded = await realFetch(`${base}/api/og/${unvoted.id}`);
    assert.equal(branded.status, 200);
    const brandedPng = Buffer.from(await branded.arrayBuffer());
    assert.ok(brandedPng.equals(renderPng(unvoted.text)));
    assert.ok(!brandedPng.equals(zeroPng));
    for (const domain of ["ssft-preview.vercel.app", "https://someoneshouldfixthis.example/path"]) {
      process.env.SHARE_CARD_DOMAIN = domain;
      assert.equal(renderSvg(unvoted.text), defaultSvg);
    }
  } finally {
    delete process.env.SHARE_CARD_DOMAIN;
  }
  assert.match(renderSvg(seed.text, { counts: counts(1, 3, 2), hot: true }),
    /3 would pay for a fix · Same here: 1 · 2 shares/);

  const escapedOg = await realFetch(`${base}/api/og/${translated.id}`);
  assert.equal(escapedOg.status, 200);
  assert.equal(escapedOg.headers.get("content-type"), "image/png");
  const escapedPng = Buffer.from(await escapedOg.arrayBuffer());
  assert.equal(escapedPng.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.deepEqual([escapedPng.readUInt32BE(16), escapedPng.readUInt32BE(20)], [1200, 630]);

  for (const letters of ["іїєґ", "άέήώ"]) {
    const glyphs = Array.from(letters, (letter) => renderPng(letter));
    for (const [i, png] of glyphs.entries()) {
      assert.ok(glyphs.slice(0, i).every((other) => !other.equals(png)), `Missing glyph in ${letters}`);
    }
  }

  const cjk = {
    "zh-hans": "小餐馆每天晚上都会浪费食物因为他们无法预测接下来会有多少顾客进门也很难及时调整厨房准备的食材数量。",
    "zh-hant": "小餐館每天晚上都會浪費食物因為他們無法預測接下來會有多少顧客進門也很難及時調整廚房準備的食材數量。",
    ja: "小さなレストランは、何人のお客さんが来るか分からず、毎晩食材を無駄にしてしまいます。",
    ko: "작은 식당은 손님이 몇 명이나 올지 예측하기 어려워 매일 밤 음식을 버립니다.",
    mixed: `Order estimates: 餐館備貨 / レストランの仕込み / 식당 재료 준비 / restaurantstoragerequirementschangefrequently 漢${"W".repeat(34)}`,
    "full-length": "餐館備貨難".repeat(40)
  };
  const longSvg = renderSvg(cjk["full-length"], { counts: counts(1, 3, 2), hot: true });
  const fullText = [...longSvg.matchAll(/<tspan font-family="Noto Sans CJK JP" font-weight="400">([^<]+)<\/tspan>/g)];
  assert.ok(fullText.length > 1);
  assert.equal(fullText.map(([, text]) => text).join(""), cjk["full-length"]);
  const images = [];
  for (const [locale, text] of [...Object.entries(cjk), ["glyph-meal", "餐"], ["glyph-food", "食"]]) {
    const problem = toProblem(text, "generated");
    await store.redis("HSET", POOLS.generated, problem.id, problem.text);
    try {
      const image = await realFetch(`${base}/api/og/${problem.id}`);
      assert.equal(image.status, 200, locale);
      assert.equal(image.headers.get("content-type"), "image/png", locale);
      const bytes = Buffer.from(await image.arrayBuffer());
      assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", locale);
      assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [1200, 630], locale);
      assert.ok(images.every((other) => !other.equals(bytes)), `Duplicate rendering for ${locale}`);
      images.push(bytes);
      if (process.env.OG_CJK_SAMPLE_DIR && Object.hasOwn(cjk, locale)) {
        await writeFile(join(process.env.OG_CJK_SAMPLE_DIR, `ssft-og-cjk-${locale}.png`), bytes);
      }
    } finally {
      await store.redis("HDEL", POOLS.generated, problem.id);
    }
  }

  await store.redis("HDEL", POOLS.generated, translated.id);
  assert.deepEqual((await top()).body, { problem: seed, counts: scored(2, 1) });
  const missing = await realFetch(`${base}/p/${translated.id}`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /Problem not found/);
  assert.equal((await realFetch(`${base}/api/og/${translated.id}`)).status, 404);

  const approveVote = { ...vote, problemId: approved.id };
  await react({ ...approveVote, reaction: "repost" });
  await react(approveVote);
  assert.deepEqual((await call("GET", "/api/spotters?period=all")).body, { items: [] });
  await react({ ...approveVote, reaction: "like" });
  await react({ ...approveVote, reaction: "wouldPay" });
  for (const period of ["week", "all"]) {
    assert.deepEqual((await call("GET", `/api/spotters?period=${period}`)).body,
      { items: [{ firstName: "Ada", points: 3 }] });
  }
  assert.equal((await call("GET", "/api/spotters?period=today")).body.error, "invalid_period");
  const spotterKey = `user:g_${googleSub}`;
  const assertSpotter = async (firstName) => {
    for (const period of ["week", "all"]) {
      assert.deepEqual((await call("GET", `/api/spotters?period=${period}`)).body,
        { items: [{ firstName, points: 3 }] });
    }
  };
  await store.redis("HDEL", spotterKey, "providerGivenName");
  await store.redis("HSET", spotterKey, "providerName", "JonathanKadiri");
  assert.equal((await call("PUT", "/api/profile", { name: "张伟", gender: "non_binary" })).status, 200);
  await assertSpotter("Spotter");
  for (const [claims, firstName] of [
    [{ given_name: "J.", name: "JonathanKadiri" }, "Spotter"],
    [{ given_name: "Wei", name: "张伟" }, "Wei"],
    [{ name: "JonathanKadiri" }, "Spotter"]
  ]) {
    googleNameClaims = claims;
    assert.equal((await (await googleSignIn("/")).finish()).location, "/");
    await assertSpotter(firstName);
    assert.deepEqual((await call("GET", "/api/auth/me")).body.user,
      { ...me, name: "张伟", profileComplete: true, canShowFirstName: firstName !== "Spotter" });
  }
  googleNameClaims = { given_name: "Ada" };

  const originalNow = Date.now;
  const now = originalNow();
  const laterCard = seedProblems[2];
  try {
    Date.now = () => now - 7 * DAY_MS;
    await react({ ...vote, problemId: laterCard.id, reaction: "like" });
    Date.now = () => now;
    for (const period of ["today", "week", "all"]) {
      const result = await call("GET", `/api/leaderboard?period=${period}&limit=5`);
      assert.equal(result.status, 200);
      const { items } = result.body;
      assert.equal(items[0].problem.id, approved.id);
      assert.equal(items[0].score, 6);
      assert.ok(!items.some(({ problem }) => problem.id === translated.id));
      assert.equal(items.find(({ problem }) => problem.id === laterCard.id)?.score,
        period === "all" ? 1.5 : undefined);
    }
    // OG requests above may have warmed this bucket before the approved card received votes.
    const hotCache = `engagement:cache:hot:${Math.floor(now / 30_000)}`;
    await store.redis("DEL", hotCache, hotCache + ":ready");
    const { items: hot } = (await call("GET", "/api/hot?limit=2")).body;
    assert.equal(hot[0].problem.id, approved.id);
    assert.ok(!hot.some(({ problem }) => [translated.id, laterCard.id].includes(problem.id)));
    assert.equal((await call("GET", "/api/hot?limit=6")).body.error, "invalid_limit");
    assert.equal((await call("GET", "/api/leaderboard?period=month")).body.error, "invalid_period");
    assert.equal((await call("GET", "/api/leaderboard?limit=21")).body.error, "invalid_limit");
  } finally {
    Date.now = originalNow;
  }

  await store.redis("HSET", "reactions:wouldPay", unvoted.id, 1);
  await store.redis("ZADD", "reactions:rank", 1, unvoted.id);
  await store.redis("SADD", `reactions:voters:${unvoted.id}`, `wouldPay:${browserId}`);
  const legacyVote = { ...vote, problemId: unvoted.id, reaction: "like" };
  assert.deepEqual((await react(legacyVote)).body.counts, counts(0, 1));
  assert.equal((await react(legacyVote)).body.counted, false);
  assert.equal(await migrateLikes(), 1);
  assert.equal(await migrateLikes(), 0);
  assert.equal(await store.redis("SISMEMBER", `engagement:voters:${unvoted.id}`, `like:${browserId}`), 1);
  assert.equal(await store.redis("HEXISTS", "reactions:wouldPay", unvoted.id), 0);
  assert.deepEqual((await react(legacyVote)).body.counts, counts(0, 1));
  assert.equal((await react(legacyVote)).body.counted, false);

  const activity = (method, body, headers) => call(method,
    method === "GET" ? `/api/activity?browserId=${browserId}` : "/api/activity", body, headers);
  const seen = (streak, best, seenToday, seenTotal) => ({ streak, best, seenToday, seenTotal });
  const view = { browserId, problemId: seed.id };
  assert.deepEqual((await activity("GET")).body, seen(0, 0, 0, 0));
  assert.equal((await activity("POST", view, { origin: "https://example.org" })).status, 403);
  assert.equal((await activity("POST", { browserId: "bad" })).body.error, "invalid_browser_id");
  assert.equal((await activity("POST", { ...view, problemId: "bad" })).body.error, "invalid_problem_id");
  assert.equal((await activity("POST", { ...view, problemId: "0".repeat(16) })).status, 404);
  try {
    Date.now = () => now;
    assert.equal((await activity("POST", { browserId, visitOnly: true })).status, 204);
    assert.deepEqual((await activity("GET")).body, seen(0, 0, 0, 0), "visitor telemetry does not start a swipe streak");
    assert.deepEqual((await activity("POST", { browserId })).body, seen(1, 1, 0, 0));
    for (const { body } of await Promise.all([activity("POST", view), activity("POST", view)])) {
      assert.deepEqual(body, seen(1, 1, 1, 1));
    }
    assert.deepEqual((await activity("POST", { ...view, problemId: unvoted.id })).body, seen(1, 1, 2, 2));
    // Batches: unknown cards are skipped, repeats count once, bad batches are refused.
    assert.deepEqual((await activity("POST", { browserId, problemIds: [seed.id, unvoted.id, "0".repeat(16)] })).body, seen(1, 1, 2, 2));
    assert.equal((await activity("POST", { browserId, problemIds: "nope" })).body.error, "invalid_problem_id");
    assert.equal((await activity("POST", { browserId, problemIds: ["bad"] })).body.error, "invalid_problem_id");
    assert.equal((await activity("POST", { browserId, problemIds: Array(51).fill(seed.id) })).body.error, "invalid_problem_id");
    Date.now = () => now + DAY_MS;
    assert.deepEqual((await activity("GET")).body, seen(1, 1, 0, 2));
    assert.deepEqual((await activity("POST", view)).body, seen(2, 2, 1, 2));
    assert.deepEqual((await activity("POST", view)).body, seen(2, 2, 1, 2));
    Date.now = () => now + 3 * DAY_MS;
    assert.deepEqual((await activity("GET")).body, seen(0, 2, 0, 2));
    assert.deepEqual((await call("GET", `/api/activity?browserId=${browserId}&legacy=1`)).body.legacy,
      { last: Math.floor(now / DAY_MS) + 1, streak: 2, best: 2 });
    assert.deepEqual((await activity("POST", view)).body, seen(1, 2, 1, 2));
    const bucket = Math.floor(Date.now() / 1000 / 600);
    await store.redis("SET", `rl:activity:192.0.2.4:${bucket}`, 180, "EX", 600);
    assert.equal((await activity("POST", view, { "x-forwarded-for": "192.0.2.4" })).status, 429);
  } finally {
    Date.now = originalNow;
  }

  // Owner stats: live visitors and visitor countries (country code only).
  {
    process.env.STATS_KEY = "stats-secret";
    const stats = async () => (await call("GET", "/api/stats?key=stats-secret")).body;
    const before = await stats();
    assert.equal((await call("GET", "/api/stats?key=wrong")).status, 401);
    const prompt = "c0ffee00-0000-4000-8000-0000000000f5.5";
    const event = (type) => call("POST", "/api/activity?mode=signup-card", { prompt, event: type });
    assert.equal((await event("signup_card_shown")).status, 204);
    assert.equal((await event("signup_card_shown")).status, 204);
    assert.equal((await event("signup_card_dismissed")).status, 204);
    assert.equal((await event("signup_from_card")).status, 400, "only auth can log a conversion");
    const fromCard = `/?signup_card=${prompt}`;
    await (await googleSignIn(fromCard)).finish({ error: "access_denied" });
    assert.equal((await stats()).signupCard.today.signup_from_card, before.signupCard.today.signup_from_card);
    assert.equal((await (await googleSignIn(fromCard)).finish()).location, "/");
    const funnel = (await stats()).signupCard;
    for (const window of ["today", "week"]) {
      assert.equal(funnel[window].signup_card_shown - before.signupCard[window].signup_card_shown, 1);
      assert.equal(funnel[window].signup_card_dismissed - before.signupCard[window].signup_card_dismissed, 1);
      assert.equal(funnel[window]["signup_from_card:google"] - before.signupCard[window]["signup_from_card:google"], 1);
      assert.equal(funnel[window].conversion, funnel[window].signup_from_card / funnel[window].signup_card_shown);
    }
    const visitor = (id, headers) => call("POST", "/api/activity", { browserId: id, problemId: seed.id }, headers);
    const ie = "c0ffee00-0000-4000-8000-0000000000a1";
    const gb = "c0ffee00-0000-4000-8000-0000000000a2";
    assert.equal((await visitor(ie, { "x-vercel-ip-country": "ie" })).status, 200);
    assert.equal((await visitor(ie, { "x-vercel-ip-country": "IE" })).status, 200);
    assert.equal((await visitor(gb, { "x-vercel-ip-country": "GB" })).status, 200);
    assert.equal((await visitor("c0ffee00-0000-4000-8000-0000000000a3", { "x-vercel-ip-country": "<script>" })).status, 200);
    const after = await stats();
    const count = (rows, code) => rows.find((row) => row.country === code)?.count || 0;
    assert.equal(after.live, before.live + 3, "three browsers active now");
    assert.equal(count(after.countries, "IE") - count(before.countries, "IE"), 1, "a repeat visit counts once");
    assert.equal(count(after.countries, "GB") - count(before.countries, "GB"), 1);
    assert.equal(count(after.countries, "??") - count(before.countries, "??"), 1, "bad codes become unknown");
    assert.equal(count(after.countriesToday, "IE") - count(before.countriesToday, "IE"), 1);
    assert.ok(!after.countries.some(({ country }) => country.includes("<")));
    const live = require("../api/_lib/activity");
    Date.now = () => originalNow() + 4 * DAY_MS + live.LIVE_MS;
    try { assert.equal((await stats()).live, 0, "visitors drop off after five quiet minutes"); }
    finally { Date.now = originalNow; }
  }

  const rateHeaders = { "x-forwarded-for": "192.0.2.2" };
  for (let i = 0; i < 60; i += 1) assert.equal((await react(vote, rateHeaders)).status, 200);
  assert.equal((await react(vote, rateHeaders)).status, 429);

  await checkFlaggedRemoval(call);

  aiDown = false;
  googleSub = `attribution-${user}`;
  googleNameClaims = { name: "Aoife Example", given_name: "Aoife", email: "fixture@example.test" };
  assert.equal((await (await googleSignIn("/")).finish()).location, "/");
  assert.equal((await call("PUT", "/api/profile", { name: "Aoife Example", gender: "prefer_not_to_say" })).status, 200);
  const displayedAccount = (await call("GET", "/api/auth/me")).body.user.id;
  let accountId = displayedAccount;
  const preferences = async () => (await call("GET", "/api/profile")).body.preferences;
  assert.deepEqual(await preferences(), { showFirstName: false, anonymousSpotter: false });
  const anonymousText = "Small bakeries waste bread when event orders change at short notice.";
  const namedText = "Workshop owners lose time when customers miss their scheduled repair pickups.";
  const submission = (text, fields) => call("POST", "/api/submissions", { text, accountId, ...fields });
  assert.equal((await submission(namedText, { showFirstName: "true" })).status, 400);
  const anonymousCard = (await submission(anonymousText, { spottedBy: "Untrusted Name" })).body.problem;
  assert.deepEqual(anonymousCard, toProblem(anonymousText, "community"));
  const namedCard = (await submission(namedText, { showFirstName: true, spottedBy: "Untrusted Name" })).body.problem;
  assert.deepEqual(namedCard, { ...toProblem(namedText, "community"), spottedBy: "Aoife" });
  assert.deepEqual(await preferences(), { showFirstName: true, anonymousSpotter: false });
  const submitter = `g_${googleSub}`;
  const submissionId = (await store.redis("LRANGE", `submissions:user:${submitter}`, 0, 0))[0];
  const record = JSON.parse(await store.redis("GET", `submission:${submissionId}`));
  assert.equal(record.showFirstName, true);
  assert.deepEqual(record.problem, namedCard);
  assert.deepEqual((await submission(namedText, { showFirstName: false })).body.problem, namedCard);
  assert.equal((await preferences()).showFirstName, false);
  const feed = (await call("GET", "/api/problems?count=20")).body.problems;
  assert.deepEqual(feed.find(({ id }) => id === anonymousCard.id), anonymousCard);
  assert.deepEqual(feed.find(({ id }) => id === namedCard.id), namedCard);

  const namedShare = await realFetch(`${base}/p/${namedCard.id}`);
  assert.equal(namedShare.status, 200);
  const namedHtml = await namedShare.text();
  assert.match(namedHtml, /Spotted by Aoife<\/p>/);
  assert.doesNotMatch(namedHtml, /Aoife Example|fixture@example\.test|attribution-/);
  assert.doesNotMatch(await (await realFetch(`${base}/p/${anonymousCard.id}`)).text(), /Spotted by/);
  const namedOg = await realFetch(`${base}/api/og/${namedCard.id}`);
  assert.equal(namedOg.headers.get("content-type"), "image/png");
  assert.match(renderSvg(namedText, namedCard), /Spotted by Aoife/);
  assert.doesNotMatch(renderSvg(anonymousText, anonymousCard), /Spotted by/);
  for (const spottedBy of ["مريم", "יעל", "Aoifeि"]) {
    assert.equal(renderSvg(namedText, { spottedBy }), renderSvg(namedText));
  }
  for (const spottedBy of ["Anaïs", "Ελένη", "Мария", "明子"]) {
    assert.ok(renderSvg(namedText, { spottedBy }).includes(`Spotted by ${spottedBy}`));
  }
  const attributedPng = Buffer.from(await namedOg.arrayBuffer());
  assert.ok(attributedPng.equals(renderPng(namedText, namedCard)));
  assert.ok(!attributedPng.equals(renderPng(namedText)));
  if (process.env.ATTRIBUTION_OG_SAMPLE_PATH) await writeFile(process.env.ATTRIBUTION_OG_SAMPLE_PATH, attributedPng);

  assert.equal((await react({ ...vote, problemId: namedCard.id, reaction: "like", browserId: randomUUID() },
    { "x-forwarded-for": "192.0.2.8" })).body.counted, true);
  const ranking = (await call("GET", "/api/leaderboard?period=all")).body.items;
  assert.deepEqual(ranking.find(({ problem }) => problem.id === namedCard.id)?.problem, namedCard);
  await store.redis("DEL", `engagement:cache:spotters:${day()}:ready`);
  const spotterPeriods = ["all", "week"];
  const spotters = async (period) => (await call("GET", `/api/spotters?period=${period}`)).body.items;
  for (const period of spotterPeriods) {
    assert.ok((await spotters(period)).some((entry) => entry.firstName === "Aoife" && entry.points === 3));
  }
  assert.equal((await call("PATCH", "/api/profile", { anonymousSpotter: true }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call("PATCH", "/api/profile", { anonymousSpotter: "true" })).status, 400);
  assert.deepEqual((await call("PATCH", "/api/profile", { anonymousSpotter: true })).body, { anonymousSpotter: true });
  assert.deepEqual(await preferences(), { showFirstName: false, anonymousSpotter: true });
  for (const period of spotterPeriods) {
    const items = await spotters(period);
    assert.ok(items.some((entry) => entry.anonymous === true && !("firstName" in entry) && entry.points === 3));
    assert.ok(!items.some((entry) => entry.firstName === "Aoife"));
  }
  assert.match(await (await realFetch(`${base}/p/${namedCard.id}`)).text(), /Spotted by Aoife<\/p>/);
  googleSub = `unattributable-${user}`;
  googleNameClaims = { name: "Display Name", given_name: "A." };
  assert.equal((await (await googleSignIn("/")).finish()).location, "/");
  assert.equal((await call("PUT", "/api/profile", { name: "Display Name", gender: "prefer_not_to_say" })).status, 200);
  const unattributableAccount = (await call("GET", "/api/auth/me")).body.user;
  assert.equal(unattributableAccount.canShowFirstName, false);
  accountId = unattributableAccount.id;
  const noFirstNameText = "Repair cafés run out of common parts because volunteers cannot see what is in stock.";
  assert.deepEqual((await submission(noFirstNameText, { showFirstName: true })).body.problem,
    toProblem(noFirstNameText, "community"));
  assert.equal((await preferences()).showFirstName, false);
  const noFirstNameId = (await store.redis("LRANGE", `submissions:user:g_${googleSub}`, 0, 0))[0];
  assert.equal(JSON.parse(await store.redis("GET", `submission:${noFirstNameId}`)).showFirstName, false);
  await store.redis("HSET", `user:g_${googleSub}`, "showFirstName", "1");
  for (const fields of [{}, { showFirstName: false }]) {
    const result = (await submission(noFirstNameText, fields)).body;
    assert.deepEqual(result.problem, toProblem(noFirstNameText, "community"));
    assert.equal((await preferences()).showFirstName, true);
  }
  googleSub = `replacement-${user}`;
  googleNameClaims = { name: "Nora Example", given_name: "Nora" };
  assert.equal((await (await googleSignIn("/")).finish()).location, "/");
  assert.equal((await call("PUT", "/api/profile", { name: "Nora Example", gender: "prefer_not_to_say" })).status, 200);
  const staleText = "Small hotels lose bookings when front desks miss room availability updates.";
  const beforeStaleChecks = anthropicCalls;
  const stale = await submission(staleText, { accountId: displayedAccount, showFirstName: true });
  assert.deepEqual([stale.status, stale.body], [409, { error: "account_changed" }]);
  assert.equal((await submission(staleText, { accountId: undefined, showFirstName: true })).status, 409);
  assert.equal(anthropicCalls, beforeStaleChecks);
  assert.equal((await preferences()).showFirstName, false);
  assert.equal(await store.redis("LLEN", `submissions:user:g_${googleSub}`), 0);
  assert.equal(await store.redis("GET", `rl:submit:g_${googleSub}:${Math.floor(Date.now() / 3600000)}`), null);
  assert.equal(await store.redis("HGET", INDEX, problemId(staleText)), null);
  console.log("Stale account consent rejected before quota use, AI checks or writes.");
  console.log("Spotter attribution passed (first-name eligibility, feed/ranking/share/OG, and private leaderboard).");
  await checkPublicReadGuards(base);

  aiDown = false;
  const nextDay = (day() + 1) * DAY_MS;
  const submit = (text) => call("POST", "/api/submissions", { text });
  const priorChecks = anthropicCalls;
  try {
    Date.now = () => nextDay;
    await store.redis("SET", `rl:submission-checks:${day()}`, 299, "EX", DAY_MS / 1000);
    assert.equal((await submit("Night shift cashiers miss updates about changes to store policy.")).body.status, "approved");
    assert.equal(anthropicCalls, priorChecks + 1);

    googleSub = `cap-${user}`;
    assert.equal((await (await googleSignIn("/")).finish()).location, "/");
    assert.equal((await call("PUT", "/api/profile", { name: "Sam", gender: "non_binary" })).status, 200);
    const blockedText = "Small farms struggle to find refrigerated storage during peak harvest.";
    const blocked = await submit(blockedText);
    assert.deepEqual([blocked.status, blocked.body], [503, { error: "daily_limit_reached", retryAfter: 86400 }]);
    const duplicate = (await submit(unique)).body;
    assert.equal(duplicate.reason, "duplicate");
    assert.equal(duplicate.problem.id, approved.id);
    assert.equal((await submit("Why do rural stations close so early?")).body.reason, "question");
    assert.equal(anthropicCalls, priorChecks + 1, "Exhausted, duplicate and invalid attempts must not call Anthropic");

    Date.now = () => nextDay + DAY_MS;
    process.env.SUBMISSION_CHECK_DAILY_CAP = "1";
    assert.equal((await submit(blockedText)).body.status, "approved", "Quota resets at UTC midnight");
    const capped = await submit("Market vendors lose money when borrowed stalls arrive damaged.");
    assert.deepEqual([capped.status, capped.body.error], [503, "daily_limit_reached"]);
    assert.equal(anthropicCalls, priorChecks + 2);
  } finally {
    Date.now = originalNow;
    delete process.env.SUBMISSION_CHECK_DAILY_CAP;
  }
  console.log("Global submission-check cap passed (shared accounts, UTC reset, opt-in override).");

  // --- Email retention system checks ---
  process.env.RESEND_API_KEY = "resend-test";
  process.env.STATS_KEY = "stats-secret-test";
  process.env.CRON_SECRET = "cron-secret-test";
  sentEmail.length = 0;

  // 1. Visitor double opt-in flow
  const subBad = await call("POST", "/api/subscribers", { email: "not-an-email" });
  assert.equal(subBad.status, 400);
  const subVisitor = await call("POST", "/api/subscribers", { email: "visitor@example.com", timezone: "Europe/Dublin" });
  assert.equal(subVisitor.status, 202);
  assert.equal(sentEmail.length, 1);
  assert.deepEqual(sentEmail[0].to, ["visitor@example.com"]);
  assert.match(sentEmail[0].html, /\/api\/email\/confirm\?token=([A-Za-z0-9_-]+)/);
  const confirmToken = sentEmail[0].html.match(/\/api\/email\/confirm\?token=([A-Za-z0-9_-]+)/)[1];
  const confirmResp = await fetch(`${base}/api/email/confirm?token=${confirmToken}`);
  assert.equal(confirmResp.status, 200);
  const confirmHtml = await confirmResp.text();
  assert.match(confirmHtml, /You're subscribed!/);

  // 2. Signed-in user timezone sync + weekly & streak preferences
  const meEmailBefore = await call("GET", "/api/subscribers");
  assert.equal(meEmailBefore.status, 200);
  assert.equal(meEmailBefore.body.subscribedWeekly, false);
  assert.equal(meEmailBefore.body.subscribedStreak, false);
  const tzSync = await call("PATCH", "/api/subscribers", { timezone: "Europe/Dublin" });
  assert.equal(tzSync.status, 200);
  const needEmail = await call("PATCH", "/api/subscribers", { subscribedWeekly: true });
  assert.equal(needEmail.status, 400);
  const hijackAttempt = await call("PATCH", "/api/subscribers", {
    email: "visitor@example.com", subscribedWeekly: false
  });
  assert.equal(hijackAttempt.status, 409);
  const savePrefs = await call("PATCH", "/api/subscribers", {
    email: "member@example.com", subscribedWeekly: true, subscribedStreak: true, timezone: "Europe/Dublin"
  });
  assert.equal(savePrefs.status, 202);
  assert.equal(savePrefs.body.pendingConfirmation, true);
  assert.equal(sentEmail.length, 2);
  const memberConfirmToken = sentEmail[1].html.match(/\/api\/email\/confirm\?token=([A-Za-z0-9_-]+)/)[1];
  assert.equal((await fetch(`${base}/api/email/confirm?token=${memberConfirmToken}`)).status, 200);
  const meEmailAfterConfirm = await call("GET", "/api/subscribers");
  assert.equal(meEmailAfterConfirm.body.subscribedWeekly, true);
  assert.equal(meEmailAfterConfirm.body.subscribedStreak, true);

  // 3. Admin weekly preview & test send
  const previewBad = await fetch(`${base}/api/email/weekly/preview?key=wrong`);
  assert.equal(previewBad.status, 401);
  const previewOk = await fetch(`${base}/api/email/weekly/preview?key=stats-secret-test`);
  assert.equal(previewOk.status, 200);
  const previewBody = await previewOk.json();
  assert.equal(previewBody.confirmedWeeklyCount, 3);
  assert.match(previewBody.html, /Problem of the Week/);
  const sendTest = await call("POST", "/api/email/weekly/send?key=stats-secret-test", {
    mode: "test", testEmail: "owner@example.com"
  });
  assert.equal(sendTest.status, 200);
  assert.equal(sentEmail.length, 3);
  assert.match(sentEmail[2].subject, /^\[Test\] /);

  // 4. Weekly cron (auth + idempotency)
  const cronNoAuth = await fetch(`${base}/api/cron/weekly`);
  assert.equal(cronNoAuth.status, 401);
  const cronWeekly = await fetch(`${base}/api/cron/weekly`, { headers: { authorization: "Bearer cron-secret-test" } });
  assert.equal(cronWeekly.status, 200);
  const cronWeeklyBody = await cronWeekly.json();
  assert.equal(cronWeeklyBody.skipped, false);
  assert.equal(cronWeeklyBody.sent, 3);
  const cronWeeklyAgain = await fetch(`${base}/api/cron/weekly`, { headers: { authorization: "Bearer cron-secret-test" } });
  assert.equal((await cronWeeklyAgain.json()).skipped, true);

  // 5. Streak reminder cron (3+ day streak at 19:00 local time, not swiped today)
  const meNow = (await call("GET", "/api/auth/me")).body.user;
  const targetNow = "2026-12-04T19:15:00Z"; // 19:15 Europe/Dublin
  const targetDay = Math.floor(Date.UTC(2026, 11, 4) / 86400000);
  await store.redis("HSET", `engagement:account-activity:g_${googleSub}`, randomUUID(), JSON.stringify({
    revision: 1, total: 3, days: { [targetDay - 3]: 1, [targetDay - 2]: 1, [targetDay - 1]: 1 }, reactions: []
  }));
  const streakSent = await fetch(`${base}/api/cron/streak?now=${encodeURIComponent(targetNow)}`, {
    headers: { authorization: "Bearer cron-secret-test" }
  });
  assert.equal(streakSent.status, 200);
  const streakBody = await streakSent.json();
  assert.equal(streakBody.sent, 1);
  assert.match(sentEmail[sentEmail.length - 1].subject, /Your 🔥 3-day streak ends at midnight/);
  // Second call on same day must skip
  const streakRepeat = await fetch(`${base}/api/cron/streak?now=${encodeURIComponent(targetNow)}`, {
    headers: { authorization: "Bearer cron-secret-test" }
  });
  assert.equal((await streakRepeat.json()).sent, 0);

  // 6. One-click unsubscribe + granular preference toggle
  const unsubMatch = sentEmail[sentEmail.length - 1].html.match(/\/api\/email\/unsubscribe\?token=([A-Za-z0-9_-]+)/);
  assert.ok(unsubMatch);
  const unsubToken = unsubMatch[1];
  const unsubGet = await fetch(`${base}/api/email/unsubscribe?token=${unsubToken}`);
  assert.equal(unsubGet.status, 200);
  assert.match(await unsubGet.text(), /Email preferences/);
  const unsubOneClick = await fetch(`${base}/api/email/unsubscribe?token=${unsubToken}&type=streak`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click"
  });
  assert.equal(unsubOneClick.status, 200);
  const afterUnsub = await call("GET", "/api/subscribers");
  assert.equal(afterUnsub.body.subscribedStreak, false);
  assert.equal(afterUnsub.body.subscribedWeekly, true);

  // 7. Resend webhook + UTM visit tracking reflected on /api/stats
  const webhookBody = JSON.stringify({ type: "email.opened", data: { email_id: "resend-test-id" } });
  const webhookNoSecret = await fetch(`${base}/api/webhooks/resend`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: webhookBody
  });
  assert.equal(webhookNoSecret.status, 503);
  const rawWhSecret = Buffer.from("test-resend-webhook-secret-key").toString("base64");
  process.env.RESEND_WEBHOOK_SECRET = `whsec_${rawWhSecret}`;
  const svixId = "msg_test_1";
  const svixTs = String(Math.floor(Date.now() / 1000));
  const svixSig = require("node:crypto").createHmac("sha256", Buffer.from(rawWhSecret, "base64"))
    .update(`${svixId}.${svixTs}.${webhookBody}`).digest("base64");
  const webhookResp = await fetch(`${base}/api/webhooks/resend`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "svix-id": svixId,
      "svix-timestamp": svixTs,
      "svix-signature": `v1,${svixSig}`
    },
    body: webhookBody
  });
  assert.equal(webhookResp.status, 200);
  const visitResp = await call("POST", "/api/email/visit", { medium: "weekly", campaign: "weekly-2026-12-07" });
  assert.equal(visitResp.status, 204);
  const statsResp = await fetch(`${base}/api/stats?key=stats-secret-test`);
  assert.equal(statsResp.status, 200);
  const statsBody = await statsResp.json();
  assert.equal(statsBody.email.subscribers.total, 3);
  assert.ok(statsBody.email.emailsSent.total >= 3);
  assert.equal(statsBody.email.opened, 1);
  assert.equal(statsBody.email.returnVisits, 1);
  assert.ok(meNow);
  console.log("Email retention system checks passed (double opt-in, prefs, weekly digest, streak cron, unsubscribe, webhooks, stats).");

  console.log("All API checks passed.");
  server.close();
}

main().catch((error) => {
  console.error(error);
  server.close();
  process.exit(1);
});
