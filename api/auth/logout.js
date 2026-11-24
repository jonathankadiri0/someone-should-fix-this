"use strict";

const { send, allowMethods, checkMutation, handler } = require("../_lib/http");
const store = require("../_lib/store");
const auth = require("../_lib/auth");

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  if (store.configured()) await auth.endSession(req, res);
  send(res, 204);
});
