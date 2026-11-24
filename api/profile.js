"use strict";

const { send, fail, allowMethods, checkMutation, readJsonOrFail, handler } = require("./_lib/http");
const store = require("./_lib/store");
const auth = require("./_lib/auth");

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET", "PUT"])) return;
  if (req.method === "PUT" && !checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const user = await auth.currentUser(req);
  if (!user) return fail(res, 401, "not_signed_in");
  if (req.method === "GET") return send(res, 200, { profile: user.profile });

  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const profile = auth.parseProfile(body);
  if (!profile) return fail(res, 400, "invalid_profile");
  const missing = auth.missingFields(profile);
  if (missing.length) return send(res, 400, { error: "profile_required", missing });
  await auth.saveProfile(user.id, profile);
  send(res, 200, { profile });
});
