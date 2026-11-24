"use strict";

const { send, fail, allowMethods, handler } = require("../_lib/http");
const { allowPublicRead, RANKINGS_CACHE } = require("../_lib/public-read");
const store = require("../_lib/store");
const reactions = require("../_lib/reactions");

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET"])) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  if (!await allowPublicRead(req, res, "rankings")) return;
  send(res, 200, await reactions.top(), RANKINGS_CACHE);
});
