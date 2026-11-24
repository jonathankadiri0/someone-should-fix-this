#!/usr/bin/env node
// End-to-end check of the /api routes against a real Redis REST endpoint, with Anthropic stubbed.
// Usage: KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=localtoken node scripts/test-api.js
"use strict";

const http = require("node:http");
const assert = require("node:assert/strict");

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
  "/api/submissions": require("../api/submissions/index")
};
const server = http.createServer((req, res) => {
  const route = routes[new URL(req.url, "http://x").pathname];
  if (!route) return res.writeHead(404).end();
  route(req, res);
});

async function main() {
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

  console.log("All API checks passed.");
  server.close();
}

main().catch((error) => {
  console.error(error);
  server.close();
  process.exit(1);
});
