"use strict";

const crypto = require("node:crypto");
const { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp, handler } = require("../_lib/http");
const store = require("../_lib/store");
const auth = require("../_lib/auth");

// QA-only sign-in for Vercel Preview deploys, since QA has no Google account. It never runs in
// production and needs TEST_SIGNIN_SECRET; it signs in one fixed test user the same way the Google callback does.
function enabled() {
  return process.env.VERCEL_ENV === "preview" && Boolean(process.env.TEST_SIGNIN_SECRET);
}

function sameSecret(given) {
  const a = crypto.createHash("sha256").update(String(given || "")).digest();
  const b = crypto.createHash("sha256").update(process.env.TEST_SIGNIN_SECRET).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = handler(async (req, res) => {
  if (!enabled()) return fail(res, 404, "not_found");
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  if (!(await store.underLimit(`auth:${clientIp(req)}`, 30, 600))) return fail(res, 429, "rate_limited");
  if (!sameSecret(body.secret)) return fail(res, 401, "bad_secret");
  const userId = await auth.upsertUser({ provider: "test", subject: "qa", name: "QA Tester" });
  await auth.startSession(res, userId);
  send(res, 204);
});
