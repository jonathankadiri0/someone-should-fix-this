"use strict";

const { allowMethods, clientIp, fail, handler } = require("../../_lib/http");
const store = require("../../_lib/store");
const auth = require("../../_lib/auth");
const providers = require("../../_lib/auth-providers");
const signupCard = require("../../_lib/signup-card");
const follows = require("../../_lib/follows");
const { redirect, safeReturn, sameState, withAuthError } = require("../../_lib/oauth");

module.exports = handler(async (req, res) => {
  const query = new URL(req.url, "http://x").searchParams;
  const provider = query.get("_provider") ?? "google";
  if (!providers.enabled(provider)) return fail(res, 404, "not_found");
  if (provider === "email") return providers.email.verifyCode(req, res);
  if (!allowMethods(req, res, ["GET"])) return;
  const oauth = providers.oauth(provider);
  const [state, verifier, back, wanted] = String(auth.readCookie(req, oauth.STATE_COOKIE) || "").split(".");
  auth.addCookie(res, oauth.STATE_COOKIE, "", 0, oauth.STATE_PATH);
  const returnTo = safeReturn(back ? Buffer.from(back, "base64url").toString("utf8") : "/");
  const failTo = (code) => redirect(res, withAuthError(returnTo, code));

  if (query.get("error")) return failTo(query.get("error") === "access_denied" ? "cancelled" : "failed");
  if (!state || (provider === "google" && !verifier) ||
      !query.get("code") || !sameState(state, query.get("state"))) return failTo("failed");
  if (!(await store.underLimit(`auth:${clientIp(req)}`, 30, 600))) return failTo("failed");

  let identity;
  let email;
  try {
    ({ email, ...identity } = await oauth.exchangeCode(req, query.get("code"), verifier));
  } catch (error) {
    console.error(error);
    return failTo("failed");
  }
  const userId = await auth.upsertUser({ provider, ...identity });
  if (wanted && email) await follows.enable({ userId, email, problemIds: wanted.split("_").slice(1) });
  await auth.startSession(res, userId);
  redirect(res, await signupCard.completed(returnTo, provider));
});
