"use strict";

const crypto = require("node:crypto");
const { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp } = require("./http");
const store = require("./store");
const auth = require("./auth");
const resend = require("./resend");
const emailStore = require("./email-store");
const templates = require("./email-templates");
const funnel = require("./funnel");
const { siteOrigin } = require("./site-origin");
const { ID_PATTERN, findByIds } = require("./problems");

// People who asked to hear when someone builds a fix. The email address itself stays in the
// subscribers table; Redis only links subscriber ids to problem ids.
const ENABLED = "follow:enabled";
const byProblem = (id) => `follow:problem:${id}`;
const bySubscriber = (id) => `follow:sub:${id}`;
const MAX_IDS = 50;
const CONFIRM_TTL_MS = 48 * 60 * 60 * 1000;
const WINDOW_SECONDS = 60 * 60;

function cleanIds(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => typeof id === "string" && ID_PATTERN.test(id)))].slice(0, MAX_IDS);
}

async function follow(subscriberId, problemIds) {
  await store.redis("SADD", ENABLED, subscriberId);
  const ids = problemIds.length ? (await findByIds(problemIds)).filter(Boolean).map(({ id }) => id) : [];
  if (!ids.length) return ids;
  await store.redis("SADD", bySubscriber(subscriberId), ...ids);
  await Promise.all(ids.map((id) => store.redis("SADD", byProblem(id), subscriberId)));
  return ids;
}

async function unfollow(subscriberId, problemIds) {
  for (const id of problemIds) {
    await store.redis("SREM", bySubscriber(subscriberId), id);
    await store.redis("SREM", byProblem(id), subscriberId);
  }
}

async function alertsOn(subscriberId) {
  return Boolean(subscriberId) && Number(await store.redis("SISMEMBER", ENABLED, subscriberId)) === 1;
}

async function setAlerts(subscriberId, enabled) {
  await store.redis(enabled ? "SADD" : "SREM", ENABLED, subscriberId);
}

const followerIds = (problemId) => store.redis("SMEMBERS", byProblem(problemId)).then((ids) => ids || []);

// Signed in: follow straight away, or confirm an address first when the account has none
// (Google and GitHub never give us one).
async function handle(req, res) {
  if (!allowMethods(req, res, ["POST", "DELETE"]) || !checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const user = await auth.currentUser(req);
  if (!user) return fail(res, 401, "sign_in_required");
  const problemIds = cleanIds(body.problemIds);
  if (!problemIds.length) return fail(res, 400, "invalid_problem_id");
  if (!(await store.underLimit(`follow:user:${user.id}`, 120, WINDOW_SECONDS))) return fail(res, 429, "rate_limited");

  const existing = await emailStore.getSubscriberByUserId(user.id);
  if (req.method === "DELETE") {
    if (existing) await unfollow(existing.id, problemIds);
    return send(res, 200, { following: false });
  }
  if (existing?.confirmed) {
    await follow(existing.id, problemIds);
    await funnel.track(["followed"], user.id);
    return send(res, 200, { following: true });
  }

  const email = body.email === undefined ? null : emailStore.normalizeEmail(body.email);
  if (body.email !== undefined && !email) return fail(res, 400, "invalid_email");
  if (!email) return fail(res, 400, "email_required");
  if (!resend.configured()) return fail(res, 503, "email_not_configured");
  const byEmail = await emailStore.getSubscriberByEmail(email);
  if (byEmail && byEmail.id !== existing?.id) return fail(res, 409, "email_in_use");
  const emailHash = crypto.createHash("sha256").update(email).digest("hex");
  if (!(await store.underLimit(`email:sub:ip:${clientIp(req)}`, 20, WINDOW_SECONDS))
    || !(await store.underLimit(`email:acct:addr:${emailHash}`, 5, WINDOW_SECONDS))) {
    return fail(res, 429, "rate_limited");
  }
  const confirmToken = `fix_${emailStore.makeToken()}`;
  const pending = await emailStore.upsertSubscriber({
    email,
    userId: user.id,
    confirmed: false,
    confirmToken,
    confirmExpiresAt: new Date(Date.now() + CONFIRM_TTL_MS).toISOString(),
    timezone: emailStore.validTimezone(body.timezone) ? body.timezone : null
  });
  await follow(pending.id, problemIds);
  const origin = siteOrigin(req);
  const unsubscribeUrl = `${origin}/api/email/unsubscribe?token=${encodeURIComponent(pending.unsubscribeToken)}`;
  const rendered = templates.renderFollowConfirmEmail({
    origin, unsubscribeUrl,
    confirmUrl: `${origin}/api/email/confirm?token=${encodeURIComponent(confirmToken)}`
  });
  try {
    await resend.sendEmail({ to: [email], ...rendered });
  } catch {
    console.error("Fix alert confirmation: delivery failed");
    return fail(res, 502, "email_failed");
  }
  send(res, 202, { following: false, pendingConfirmation: true });
}

module.exports = { handle, cleanIds, follow, alertsOn, setAlerts, followerIds };
