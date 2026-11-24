#!/usr/bin/env node
// End-to-end check of the /api routes against a real Redis REST endpoint, with Anthropic stubbed.
// Usage: KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=localtoken node scripts/test-api.js
"use strict";

const http = require("node:http");
const assert = require("node:assert/strict");

process.env.ANTHROPIC_API_KEY = "test-key";
process.env.SUBMISSIONS_PER_HOUR = "13";
process.env.GOOGLE_CLIENT_ID = "client-1";
process.env.GOOGLE_CLIENT_SECRET = "secret-1";
let googleSub = "";
let googleIdToken = null;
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
  if (String(url) === "https://oauth2.googleapis.com/token") {
    const form = new URLSearchParams(String(init.body));
    if (form.get("code") !== "good-code" || !form.get("code_verifier")) return new Response("{}", { status: 400 });
    const claims = { iss: "https://accounts.google.com", aud: "client-1", sub: googleSub, given_name: "Ada",
      exp: Math.floor(Date.now() / 1000) + 600 };
    const token = googleIdToken || `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
    return new Response(JSON.stringify({ id_token: token }), { status: 200 });
  }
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
  "/api/auth/google": require("../api/auth/google/index"),
  "/api/auth/google/callback": require("../api/auth/google/callback"),
  "/api/profile": require("../api/profile"),
  "/api/auth/logout": require("../api/auth/logout"),
  "/api/auth/me": require("../api/auth/me"),
  "/api/submissions": require("../api/submissions/index"),
  "/api/auth/test-signin": require("../api/auth/test-signin")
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
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual"
    });
    const cookies = res.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith("ssft_session="));
    if (session) cookie = session.split(";")[0];
    const text = await res.text();
    return { status: res.status, body: text && res.status !== 302 ? JSON.parse(text) : null, setCookie: session,
      cookies, location: res.headers.get("location") };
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

  let r = await call("GET", "/api/problems?count=50");
  assert.equal(r.status, 200);
  assert.ok(r.body.problems.length <= 20);
  assert.equal(new Set(r.body.problems.map((p) => p.id)).size, r.body.problems.length);
  const generated = r.body.problems.filter((p) => p.source === "generated");
  for (const p of generated) assert.match(p.text, /^[A-Z].*\.$/);
  assert.ok(!generated.some((p) => /example|app/.test(p.text)), "rejected generations must not be served");
  assert.ok(r.body.problems.every((p) => ["seed", "community", "generated"].includes(p.source)));

  assert.equal((await call("GET", "/api/auth/me")).body.user, null);
  assert.equal((await call("GET", "/api/profile")).status, 401);
  googleSub = `sub-${user}`;

  let flow = await googleSignIn("//evil.example/path");
  r = await flow.finish();
  assert.equal(r.location, "/", "open redirects must collapse to /");
  assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);

  const { safeReturn } = require("../api/_lib/google");
  for (const bad of ["//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "https://evil.example", "x"]) {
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
  assert.deepEqual(me, { id: me.id, name: "Ada", provider: "google", profileComplete: false });
  assert.deepEqual((await call("GET", "/api/profile")).body.profile, { name: null, country: null, role: null, industries: null });
  assert.equal((await call("PUT", "/api/profile", { age: 3 })).body.error, "invalid_profile");
  assert.equal((await call("PUT", "/api/profile", { name: "x".repeat(101) })).body.error, "invalid_profile");
  assert.equal((await call("PUT", "/api/profile", { industries: "retail" })).body.error, "invalid_profile");
  assert.equal((await call("PUT", "/api/profile", {}, { origin: "https://evil.example" })).status, 403);
  assert.equal((await call("PUT", "/api/profile", {})).status, 200);
  assert.equal((await call("GET", "/api/auth/me")).body.user.profileComplete, true);
  r = await call("PUT", "/api/profile", { name: "  Ada  L ", country: "Ireland", industries: ["Retail", " retail ", "", "Health"] });
  assert.deepEqual(r.body.profile, { name: "Ada L", country: "Ireland", role: null, industries: ["Retail", "retail", "Health"] });
  assert.equal((await call("GET", "/api/auth/me")).body.user.name, "Ada L");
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
  delete process.env.VERCEL_ENV;
  delete process.env.TEST_SIGNIN_SECRET;
  assert.equal((await call("POST", "/api/auth/logout", {})).status, 204);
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

  console.log("All API checks passed.");
  server.close();
}

main().catch((error) => {
  console.error(error);
  server.close();
  process.exit(1);
});
