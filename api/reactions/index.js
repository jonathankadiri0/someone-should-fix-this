"use strict";

const { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp, handler } = require("../_lib/http");
const { allowPublicRead, RANKINGS_CACHE } = require("../_lib/public-read");
const store = require("../_lib/store");
const { ID_PATTERN, findById } = require("../_lib/problems");
const reactions = require("../_lib/reactions");
const { BROWSER_ID, WEIGHTS, parseOptions } = require("../_lib/engagement");
const activity = require("../_lib/activity");
const spotters = require("../_lib/spotters");
const stats = require("../_lib/stats");
const comments = require("../_lib/comments");
const emailService = require("../_lib/email-service");
const follows = require("../_lib/follows");
const builds = require("../_lib/builds");
const funnel = require("../_lib/funnel");

const MAX_BATCH = 20;
const PER_WINDOW = 60;
const WINDOW_SECONDS = 600;

module.exports = handler(async (req, res) => {
  const query = new URL(req.url, "http://x").searchParams;
  const emailAction = query.get("_email");
  if (emailAction) return emailService.handle(req, res, emailAction);
  const view = query.get("_engagement");
  if (view === "activity") return activity(req, res);
  if (view === "spotters") return spotters(req, res);
  if (view === "stats") return stats(req, res);
  if (view === "comments") return comments(req, res);
  if (view === "follows") return follows.handle(req, res);
  if (view === "builds") return builds.handle(req, res);
  if (view === "leaderboard" || view === "hot") {
    if (!allowMethods(req, res, ["GET"])) return;
    const isHot = view === "hot";
    const { period, limit, error } = isHot ? parseOptions(req, null, undefined, 5) :
      parseOptions(req, ["today", "week", "all"], "all", 20);
    if (error) return fail(res, 400, error);
    if (!store.configured()) return fail(res, 503, "storage_unavailable");
    if (!await allowPublicRead(req, res, "rankings")) return;
    return send(res, 200, { items: await (isHot ? reactions.hot(limit) : reactions.board(period, limit)) }, RANKINGS_CACHE);
  }
  if (!allowMethods(req, res, ["GET", "POST"])) return;
  if (req.method === "GET") {
    const ids = query.get("ids")?.split(",");
    if (!ids || ids.length > MAX_BATCH || ids.some((id) => !ID_PATTERN.test(id))) {
      return fail(res, 400, "invalid_ids");
    }
    if (!store.configured()) return fail(res, 503, "storage_unavailable");
    const unique = [...new Set(ids)];
    const [counts, building] = await Promise.all([reactions.read(unique), builds.live(unique).catch(() => ({}))]);
    return send(res, 200, Object.keys(building).length ? { counts, building } : { counts });
  }

  if (!checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const { problemId, browserId } = body;
  const reaction = body.reaction === "wouldPay" ? "like" : body.reaction;
  if (typeof problemId !== "string" || !ID_PATTERN.test(problemId)) return fail(res, 400, "invalid_problem_id");
  if (typeof reaction !== "string" || !Object.hasOwn(WEIGHTS, reaction)) return fail(res, 400, "invalid_reaction");
  if (typeof browserId !== "string" || !BROWSER_ID.test(browserId)) return fail(res, 400, "invalid_browser_id");
  if (!(await store.underLimit(`reactions:${clientIp(req)}`, PER_WINDOW, WINDOW_SECONDS))) {
    return fail(res, 429, "rate_limited");
  }
  const problem = await findById(problemId);
  if (!problem) return fail(res, 404, "problem_not_found");
  const result = await reactions.record(problem, reaction, browserId.toLowerCase());
  if (reaction === "like") await funnel.track(["pay"], browserId.toLowerCase());
  send(res, 200, result);
});
