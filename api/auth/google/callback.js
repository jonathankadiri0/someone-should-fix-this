"use strict";

const crypto = require("node:crypto");
const { allowMethods, clientIp, handler } = require("../../_lib/http");
const store = require("../../_lib/store");
const auth = require("../../_lib/auth");
const google = require("../../_lib/google");
const { redirect } = require("./index");

function sameState(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET"])) return;
  const query = new URL(req.url, "http://x").searchParams;
  const [state, verifier, back] = String(auth.readCookie(req, google.STATE_COOKIE) || "").split(".");
  auth.addCookie(res, google.STATE_COOKIE, "", 0, google.STATE_PATH);
  const returnTo = google.safeReturn(back ? Buffer.from(back, "base64url").toString("utf8") : "/");
  const failTo = (code) => redirect(res, `${returnTo}${returnTo.includes("?") ? "&" : "?"}auth_error=${code}`);

  if (query.get("error")) return failTo(query.get("error") === "access_denied" ? "cancelled" : "failed");
  if (!google.configured() || !store.configured() || !state || !verifier ||
      !query.get("code") || !sameState(state, query.get("state"))) return failTo("failed");
  if (!(await store.underLimit(`auth:${clientIp(req)}`, 30, 600))) return failTo("failed");

  let identity;
  try {
    identity = await google.exchangeCode(req, query.get("code"), verifier);
  } catch (error) {
    console.error(error);
    return failTo("failed");
  }
  const userId = await auth.upsertUser({ provider: "google", ...identity });
  await auth.startSession(res, userId);
  redirect(res, returnTo);
});
