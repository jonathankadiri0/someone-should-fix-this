"use strict";

const crypto = require("node:crypto");
const { allowMethods, handler } = require("../../_lib/http");
const auth = require("../../_lib/auth");
const google = require("../../_lib/google");

function redirect(res, location) {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", "no-store");
  res.end();
}

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET"])) return;
  if (!google.configured()) return redirect(res, "/?auth_error=failed");
  const query = new URL(req.url, "http://x").searchParams;
  const state = google.b64url(crypto.randomBytes(24));
  const verifier = google.b64url(crypto.randomBytes(32));
  const back = google.b64url(google.safeReturn(query.get("return")));
  auth.addCookie(res, google.STATE_COOKIE, `${state}.${verifier}.${back}`, 600, google.STATE_PATH);
  redirect(res, google.authorizeUrl(req, state, verifier));
});

module.exports.redirect = redirect;
