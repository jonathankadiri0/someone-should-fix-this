"use strict";

const { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp, handler } = require("../_lib/http");
const store = require("../_lib/store");
const auth = require("../_lib/auth");

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  if (!(await store.underLimit(`auth:${clientIp(req)}`, 20, 600))) return fail(res, 429, "rate_limited");

  const username = auth.normalizeUsername(body.username);
  const stored = auth.validUsername(username) && typeof body.password === "string"
    ? await store.redis("HGET", `user:${username}`, "password")
    : null;
  if (!stored || !(await auth.verifyPassword(body.password, stored))) return fail(res, 401, "invalid_credentials");

  await auth.startSession(res, username);
  send(res, 200, { user: { username } });
});
