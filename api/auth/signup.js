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
  if (!auth.validUsername(username)) return fail(res, 400, "invalid_username");
  if (!auth.validPassword(body.password)) return fail(res, 400, "invalid_password");

  const created = await store.redis("HSETNX", `user:${username}`, "password", await auth.hashPassword(body.password));
  if (created !== 1) return fail(res, 409, "username_taken");
  await store.redis("HSET", `user:${username}`, "createdAt", new Date().toISOString());

  await auth.startSession(res, username);
  send(res, 201, { user: { username } });
});
