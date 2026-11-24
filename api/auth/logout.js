"use strict";

const { send, fail, allowMethods, checkMutation, handler } = require("../_lib/http");
const store = require("../_lib/store");
const auth = require("../_lib/auth");

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  await auth.endSession(req, res);
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  send(res, 204);
});
