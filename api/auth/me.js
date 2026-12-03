"use strict";

const { send, allowMethods, handler } = require("../_lib/http");
const store = require("../_lib/store");
const auth = require("../_lib/auth");
const providers = require("../_lib/auth-providers");
const data = require("../_lib/supabase-data");

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET"])) return;
  const user = store.configured() ? await auth.currentUser(req) : null;
  send(res, 200, { user: auth.publicUser(user), comments: data.enabled && store.configured(),
    providers: providers.available() });
});
