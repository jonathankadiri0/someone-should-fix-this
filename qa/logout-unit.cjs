"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

test("logout revokes the Redis session and clears its cookie even without Supabase credentials", async (t) => {
  process.env.DATA_BACKEND = "supabase";
  process.env.KV_REST_API_URL = "http://127.0.0.1:1";
  process.env.KV_REST_API_TOKEN = "test-token";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const logout = require("../api/auth/logout");
  const sessionId = "a".repeat(32);
  const sessionKey = `session:${sessionId}`;
  const sessions = new Set([sessionKey]);
  t.mock.method(globalThis, "fetch", async (url, req) => {
    assert.equal(url, "http://127.0.0.1:1");
    assert.deepEqual(JSON.parse(req.body), ["DEL", sessionKey]);
    return Response.json({ result: Number(sessions.delete(sessionKey)) });
  });
  const headers = new Map();
  const res = { setHeader: headers.set.bind(headers), getHeader: headers.get.bind(headers), end() {} };

  await logout({ method: "POST", headers: { host: "localhost", origin: "http://localhost",
    "content-type": "application/json", cookie: `ssft_session=${sessionId}` } }, res);

  assert.equal(sessions.has(sessionKey), false);
  assert.match(headers.get("Set-Cookie")[0], /^ssft_session=; Path=\/; Max-Age=0;/);
  assert.equal(res.statusCode, 503);
});
