"use strict";

const crypto = require("node:crypto");
const { send, fail, allowMethods, checkMutation, readJsonOrFail } = require("./http");
const store = require("./store");
const auth = require("./auth");
const resend = require("./resend");
const emailStore = require("./email-store");
const templates = require("./email-templates");
const follows = require("./follows");
const funnel = require("./funnel");
const { siteOrigin } = require("./site-origin");
const { ownerKeyError } = require("./owner-key");
const { ID_PATTERN, findById, findByIds } = require("./problems");

// "I'm building this": a signed-in builder adds a link, the owner approves it, and only then does
// it show on the card and go out to the people who asked to hear about a fix.
const BUILDS = "builds";
const LIVE = "builds:live";
const sentKey = (id) => `builds:sent:${id}`;
const BUILD_ID = /^[0-9a-f]{16}$/;
const PER_DAY = 5;
const SEND_BUDGET_MS = 7000;

// A public https page, never an address with credentials, a port or a bare IP.
function cleanLink(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || raw.length > 300) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    if (url.protocol === "http:") url.protocol = "https:";
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i.test(url.hostname)) return null;
    return url.href.length <= 300 ? url.href : null;
  } catch { return null; }
}

const parse = (raw) => { try { return JSON.parse(raw); } catch { return null; } };
const save = (build) => store.redis("HSET", BUILDS, build.id, JSON.stringify(build));

// { problemId: { count, link } } for the cards that have an approved build.
async function live(problemIds) {
  if (!problemIds.length) return {};
  const rows = await store.redis("HMGET", LIVE, ...problemIds);
  return Object.fromEntries(problemIds.flatMap((id, i) => {
    const links = parse(rows?.[i]);
    return Array.isArray(links) && links.length ? [[id, { count: links.length, link: links[0].link }]] : [];
  }));
}

async function publish(build) {
  const links = parse(await store.redis("HGET", LIVE, build.problemId)) || [];
  if (links.some(({ id }) => id === build.id)) return;
  await store.redis("HSET", LIVE, build.problemId, JSON.stringify([...links, { id: build.id, link: build.link }]));
}

async function create(req, res, body) {
  const user = await auth.currentUser(req);
  if (!user) return fail(res, 401, "sign_in_required");
  const { problemId } = body;
  if (typeof problemId !== "string" || !ID_PATTERN.test(problemId)) return fail(res, 400, "invalid_problem_id");
  const link = cleanLink(body.link);
  if (!link) return fail(res, 400, "invalid_link");
  if (!await findById(problemId)) return fail(res, 404, "problem_not_found");
  if (!(await store.underLimit(`builds:user:${user.id}`, PER_DAY, 86400))) return fail(res, 429, "rate_limited");
  // The same builder adding the same problem again updates nothing and asks for no second review.
  const id = crypto.createHash("sha256").update(`${user.id}:${problemId}:${link}`).digest("hex").slice(0, 16);
  const created = await store.redis("HSETNX", BUILDS, id, JSON.stringify({
    id, problemId, link, userId: user.id, status: "pending", createdAt: new Date().toISOString()
  }));
  if (Number(created) === 1) await funnel.track(["built"], user.id);
  send(res, 202, { status: "pending" });
}

async function recipients(build) {
  const ids = await follows.followerIds(build.problemId);
  const list = [];
  for (const id of ids) {
    const subscriber = await emailStore.getSubscriberById(id);
    if (subscriber?.confirmed && subscriber.userId !== build.userId && await follows.alertsOn(id)) list.push(subscriber);
  }
  return list;
}

// Safe to call again: everyone already emailed about this build is skipped.
async function notify(req, build) {
  const problem = await findById(build.problemId);
  const people = problem ? await recipients(build) : [];
  const origin = siteOrigin(req);
  const deadline = Date.now() + SEND_BUDGET_MS;
  let sent = 0;
  let left = 0;
  for (const subscriber of people) {
    if (Date.now() > deadline) { left++; continue; }
    // Claimed before sending, so two clicks can't email someone twice.
    if (Number(await store.redis("SADD", sentKey(build.id), subscriber.id)) !== 1) continue;
    const unsubscribeUrl = `${origin}/api/email/unsubscribe?token=${encodeURIComponent(subscriber.unsubscribeToken)}&type=fix`;
    const rendered = templates.renderFixAlertEmail({ origin, problem, link: build.link, unsubscribeUrl });
    try {
      await resend.sendEmail({
        to: [subscriber.email], ...rendered,
        headers: { "List-Unsubscribe": `<${unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
      });
      sent++;
    } catch {
      await store.redis("SREM", sentKey(build.id), subscriber.id);
      left++;
    }
  }
  return { sent, left };
}

async function review(req, res, body) {
  const denied = ownerKeyError(req);
  if (denied) return fail(res, denied.status, denied.error);
  if (typeof body.id !== "string" || !BUILD_ID.test(body.id) || !["approve", "reject"].includes(body.action)) {
    return fail(res, 400, "invalid_action");
  }
  const build = parse(await store.redis("HGET", BUILDS, body.id));
  if (!build) return fail(res, 404, "build_not_found");
  if (body.action === "reject") {
    if (build.status !== "pending") return fail(res, 409, "already_reviewed");
    await save({ ...build, status: "rejected" });
    return send(res, 200, { status: "rejected" });
  }
  if (build.status === "rejected") return fail(res, 409, "already_reviewed");
  if (!resend.configured()) return fail(res, 503, "email_not_configured");
  await publish(build);
  const result = await notify(req, build);
  await save({ ...build, status: "live", unsent: result.left });
  send(res, 200, { status: "live", ...result });
}

async function list(req, res) {
  const denied = ownerKeyError(req);
  if (denied) return fail(res, denied.status, denied.error);
  const builds = (await store.redis("HVALS", BUILDS) || []).map(parse)
    .filter((build) => build && (build.status === "pending" || build.unsent > 0))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, 30);
  const problems = await findByIds(builds.map(({ problemId }) => problemId));
  send(res, 200, { builds: await Promise.all(builds.map(async (build, i) => ({
    id: build.id, link: build.link, status: build.status, createdAt: build.createdAt,
    problem: problems[i]?.text || "This problem has been removed", followers: (await recipients(build)).length
  }))) });
}

async function handle(req, res) {
  if (!allowMethods(req, res, ["GET", "POST", "PATCH"])) return;
  if (req.method !== "GET" && !checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  if (req.method === "GET") return list(req, res);
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  return req.method === "POST" ? create(req, res, body) : review(req, res, body);
}

module.exports = { handle, live, cleanLink };
