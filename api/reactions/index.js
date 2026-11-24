"use strict";

const { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp, handler } = require("../_lib/http");
const store = require("../_lib/store");
const { ID_PATTERN, findById } = require("../_lib/problems");
const reactions = require("../_lib/reactions");

const BROWSER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BATCH = 20;
const PER_WINDOW = 60;
const WINDOW_SECONDS = 600;

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET", "POST"])) return;
  if (req.method === "GET") {
    const ids = new URL(req.url, "http://x").searchParams.get("ids")?.split(",");
    if (!ids || ids.length > MAX_BATCH || ids.some((id) => !ID_PATTERN.test(id))) {
      return fail(res, 400, "invalid_ids");
    }
    if (!store.configured()) return fail(res, 503, "storage_unavailable");
    return send(res, 200, { counts: await reactions.read([...new Set(ids)]) });
  }

  if (!checkMutation(req, res)) return;
  if (!store.configured()) return fail(res, 503, "storage_unavailable");
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const { problemId, reaction, browserId } = body;
  if (typeof problemId !== "string" || !ID_PATTERN.test(problemId)) return fail(res, 400, "invalid_problem_id");
  if (reaction !== "haveThisToo" && reaction !== "wouldPay") return fail(res, 400, "invalid_reaction");
  if (typeof browserId !== "string" || !BROWSER_ID.test(browserId)) return fail(res, 400, "invalid_browser_id");
  if (!(await store.underLimit(`reactions:${clientIp(req)}`, PER_WINDOW, WINDOW_SECONDS))) {
    return fail(res, 429, "rate_limited");
  }
  if (!(await findById(problemId))) return fail(res, 404, "problem_not_found");
  send(res, 200, await reactions.record(problemId, reaction, browserId.toLowerCase()));
});
