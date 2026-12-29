"use strict";

const { send, fail, allowMethods, checkMutation, readJsonOrFail } = require("./http");
const store = require("./store");
const auth = require("./auth");
const emailStore = require("./email-store");
const funnel = require("./funnel");
const { ID_PATTERN, findByIds } = require("./problems");

// People who asked to hear when someone builds a fix. The email address itself stays in the
// subscribers table; Redis only links subscriber ids to problem ids.
const ENABLED = "follow:enabled";
const byProblem = (id) => `follow:problem:${id}`;
const bySubscriber = (id) => `follow:sub:${id}`;
const MAX_IDS = 50;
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

// Turns alerts on for an address the person has just proven is theirs (Google, or an emailed code).
async function enable({ userId, email, timezone, problemIds }) {
  try {
    const existing = await emailStore.getSubscriberByUserId(userId);
    const subscriber = existing?.confirmed ? existing : await emailStore.upsertSubscriber({
      email, userId, confirmed: true, timezone, consentGivenAt: new Date().toISOString()
    });
    await follow(subscriber.id, cleanIds(problemIds));
    await funnel.track(["followed"], userId);
  } catch (error) { console.error("Fix alerts could not be saved", error.message); }
}

// Signed in with a confirmed address: follow or unfollow straight away.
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
  if (!existing?.confirmed) return fail(res, 400, "email_required");
  await follow(existing.id, problemIds);
  await funnel.track(["followed"], user.id);
  send(res, 200, { following: true });
}

module.exports = { handle, enable, cleanIds, follow, alertsOn, setAlerts, followerIds };
