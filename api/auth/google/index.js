"use strict";

const crypto = require("node:crypto");
const { allowMethods, fail, handler } = require("../../_lib/http");
const auth = require("../../_lib/auth");
const providers = require("../../_lib/auth-providers");
const follows = require("../../_lib/follows");
const { b64url, safeReturn, redirect } = require("../../_lib/oauth");

module.exports = handler(async (req, res) => {
  const query = new URL(req.url, "http://x").searchParams;
  const provider = query.get("_provider") ?? "google";
  if (!providers.enabled(provider)) return fail(res, 404, "not_found");
  if (provider === "email") return providers.email.requestCode(req, res);
  if (!allowMethods(req, res, ["GET"])) return;
  const oauth = providers.oauth(provider);
  const state = b64url(crypto.randomBytes(24));
  const verifier = provider === "google" ? b64url(crypto.randomBytes(32)) : "";
  const back = b64url(safeReturn(query.get("return")));
  // "Tell me when it's fixed" needs an address, so only that button asks Google for one.
  const alerts = provider === "google" && query.get("alerts") === "1";
  const wanted = alerts ? `.${["alerts", ...follows.cleanIds((query.get("follow") || "").split(","))].join("_")}` : "";
  auth.addCookie(res, oauth.STATE_COOKIE, `${state}.${verifier}.${back}${wanted}`, 600, oauth.STATE_PATH);
  redirect(res, oauth.authorizeUrl(req, state, verifier, alerts));
});
