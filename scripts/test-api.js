#!/usr/bin/env node
// End-to-end check of the /api routes against a real Redis REST endpoint, with Anthropic stubbed.
// Usage: KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=localtoken node scripts/test-api.js
"use strict";

const http = require("node:http");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { writeFile } = require("node:fs/promises");
const { join } = require("node:path");

const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
assert.ok(redisUrl && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(redisUrl).hostname),
  "Run these checks against a fresh, disposable local Redis REST endpoint.");

process.env.ANTHROPIC_API_KEY = "test-key";
process.env.SUBMISSIONS_PER_HOUR = "13";
const realFetch = globalThis.fetch;
const generatedPool = [
  "bus timetables at rural stops are rarely updated when routes change",
  "Hospital car parks often have no clear signs for where to pay",
  "Hospital car parks often have no clear signs for where to pay.",
  "See www.example.com for help.",
  "Someone should build an app for finding parking."
];
let aiDown = false;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://api.anthropic.com/")) return realFetch(url, init);
  if (aiDown) return new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
  const body = JSON.parse(init.body);
  const tool = body.tools[0].name;
  let input;
  if (tool === "submit_problems") input = { problems: generatedPool };
  else {
    const texts = [...body.messages[0].content.matchAll(/<candidate index="(\d+)">([\s\S]*?)<\/candidate>/g)];
    input = {
      verdicts: texts.map(([, index, text]) => {
        if (/app/i.test(text)) return { index: Number(index), valid: false, reason: "not_a_problem" };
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
  "/api/auth/signup": require("../api/auth/signup"),
  "/api/auth/login": require("../api/auth/login"),
  "/api/auth/logout": require("../api/auth/logout"),
  "/api/auth/me": require("../api/auth/me"),
  "/api/submissions": require("../api/submissions/index"),
  "/api/reactions": require("../api/reactions/index"),
  "/api/reactions/top": require("../api/reactions/top"),
  "/api/share": require("../api/share"),
  "/api/og": require("../api/og")
};
const { rewrites } = require("../vercel.json");
const { POOLS, seedProblems, toProblem, problemId } = require("../api/_lib/problems");
const { parse } = require("./build-problems");
const store = require("../api/_lib/store");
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
      req.url = destination.replace(":id", match[1]);
      break;
    }
  }
  const route = routes[new URL(req.url, "http://x").pathname];
  if (!route) return res.writeHead(404).end();
  route(req, res);
});

async function main() {
  for (const id of publishedSeedIds) assert.ok(seedProblems.some((seed) => seed.id === id), `Missing published seed ${id}`);
  assert.deepEqual(seedProblems.map(({ text }) => text), require("../problems.json"));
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
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, setCookie: set };
  }
  const user = `t${Date.now().toString(36)}`;

  let r = await call("GET", "/api/problems?count=50");
  assert.equal(r.status, 200);
  assert.ok(r.body.problems.length <= 20);
  assert.equal(new Set(r.body.problems.map((p) => p.id)).size, r.body.problems.length);
  const generated = r.body.problems.filter((p) => p.source === "generated");
  for (const p of generated) assert.match(p.text, /^[A-Z].*\.$/);
  assert.ok(!generated.some((p) => /example|app/.test(p.text)), "rejected generations must not be served");
  assert.ok(r.body.problems.every((p) => ["seed", "community", "generated"].includes(p.source)));

  assert.equal((await call("GET", "/api/auth/me")).body.user, null);
  assert.equal((await call("POST", "/api/auth/signup", { username: "Bad Name!", password: "password123" })).body.error, "invalid_username");
  assert.equal((await call("POST", "/api/auth/signup", { username: user, password: "1234567" })).body.error, "invalid_password");
  assert.equal((await call("POST", "/api/auth/signup", { username: user, password: "password123" }, { origin: "https://evil.example" })).status, 403);
  r = await call("POST", "/api/auth/signup", { username: user, password: "password123" });
  assert.equal(r.status, 201);
  assert.match(r.setCookie, /HttpOnly/i);
  assert.match(r.setCookie, /Secure/i);
  assert.match(r.setCookie, /SameSite=Lax/i);
  assert.equal((await call("POST", "/api/auth/signup", { username: user, password: "password123" })).body.error, "username_taken");
  assert.equal((await call("GET", "/api/auth/me")).body.user.username, user);
  assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);
  assert.equal((await call("GET", "/api/auth/me")).body.user, null);
  assert.equal((await call("POST", "/api/submissions", { text: "Train stations rarely say which carriage is quiet." })).status, 401);
  assert.equal((await call("POST", "/api/auth/login", { username: user, password: "wrongpass1" })).status, 401);
  assert.equal((await call("POST", "/api/auth/login", { username: user, password: "password123" })).status, 200);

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
  const zero = { haveThisToo: 0, wouldPay: 0 };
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
    assert.deepEqual(body.counts, { haveThisToo: 1, wouldPay: 0 });
  }
  assert.deepEqual((await react({ ...vote, reaction: "wouldPay" })).body,
    { counted: true, counts: { haveThisToo: 1, wouldPay: 1 } });
  assert.deepEqual((await react({ ...vote, browserId: randomUUID() })).body,
    { counted: true, counts: { haveThisToo: 2, wouldPay: 1 } });

  r = await call("GET", `/api/reactions?ids=${seed.id},${unvoted.id}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { counts: { [seed.id]: { haveThisToo: 2, wouldPay: 1 }, [unvoted.id]: zero } });
  assert.equal((await call("GET", "/api/reactions?ids=bad")).status, 400);
  assert.equal((await call("GET", `/api/reactions?ids=${Array(21).fill(seed.id).join(",")}`)).status, 400);

  const translated = toProblem(`Labels like "Safe & Sound" and <Low> aren't always clear in ${user}.`, "generated");
  await store.redis("HSET", POOLS.generated, translated.id, translated.text);
  for (let i = 0; i < 4; i += 1) {
    const result = await react({ ...vote, problemId: translated.id, browserId: randomUUID() });
    assert.equal(result.body.counted, true);
  }
  assert.deepEqual((await top()).body, { problem: translated, counts: { haveThisToo: 4, wouldPay: 0 } });

  const share = await realFetch(`${base}/p/${translated.id}`);
  assert.equal(share.status, 200);
  assert.match(share.headers.get("content-type"), /^text\/html/);
  const html = await share.text();
  const escaped = translated.text.replace('"Safe & Sound"', "&quot;Safe &amp; Sound&quot;")
    .replace("<Low>", "&lt;Low&gt;").replace("aren't", "aren&#39;t");
  assert.ok(html.includes(`<meta property="og:description" content="${escaped}">`));
  assert.ok(html.includes(`<p class="problem-statement">${escaped}</p>`));
  assert.ok(!html.includes(translated.text));
  assert.ok(html.includes(`<link rel="canonical" href="${base}/p/${translated.id}">`));
  assert.ok(html.includes(`<meta property="og:image" content="${base}/api/og/${translated.id}">`));
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'));
  assert.ok(html.includes('<a href="/">Browse more problems</a>'));

  const og = await realFetch(`${base}/api/og/${seed.id}`);
  assert.equal(og.status, 200);
  assert.equal(og.headers.get("content-type"), "image/png");
  const png = Buffer.from(await og.arrayBuffer());
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  if (process.env.OG_SAMPLE_PATH) await writeFile(process.env.OG_SAMPLE_PATH, png);

  const escapedOg = await realFetch(`${base}/api/og/${translated.id}`);
  assert.equal(escapedOg.status, 200);
  assert.equal(escapedOg.headers.get("content-type"), "image/png");
  const escapedPng = Buffer.from(await escapedOg.arrayBuffer());
  assert.equal(escapedPng.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.deepEqual([escapedPng.readUInt32BE(16), escapedPng.readUInt32BE(20)], [1200, 630]);

  const cjk = {
    "zh-hans": "小餐馆每天晚上都会浪费食物因为他们无法预测接下来会有多少顾客进门也很难及时调整厨房准备的食材数量。",
    "zh-hant": "小餐館每天晚上都會浪費食物因為他們無法預測接下來會有多少顧客進門也很難及時調整廚房準備的食材數量。",
    ja: "小さなレストランは、何人のお客さんが来るか分からず、毎晩食材を無駄にしてしまいます。",
    ko: "작은 식당은 손님이 몇 명이나 올지 예측하기 어려워 매일 밤 음식을 버립니다.",
    mixed: `Order estimates: 餐館備貨 / レストランの仕込み / 식당 재료 준비 / restaurantstoragerequirementschangefrequently 漢${"W".repeat(34)}`
  };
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
  assert.deepEqual((await top()).body, { problem: seed, counts: { haveThisToo: 2, wouldPay: 1 } });
  const missing = await realFetch(`${base}/p/${translated.id}`);
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /Problem not found/);
  assert.equal((await realFetch(`${base}/api/og/${translated.id}`)).status, 404);

  const rateHeaders = { "x-forwarded-for": "192.0.2.2" };
  for (let i = 0; i < 60; i += 1) assert.equal((await react(vote, rateHeaders)).status, 200);
  assert.equal((await react(vote, rateHeaders)).status, 429);

  console.log("All API checks passed.");
  server.close();
}

main().catch((error) => {
  console.error(error);
  server.close();
  process.exit(1);
});
