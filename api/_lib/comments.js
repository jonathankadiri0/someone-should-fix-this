"use strict";

const { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp } = require("./http");
const store = require("./store");
const data = require("./supabase-data");
const auth = require("./auth");
const { ID_PATTERN, findById } = require("./problems");
const { BROWSER_ID } = require("./engagement");

const MAX_LENGTH = 500;
const MAX_BATCH = 20;
const LIST_LIMIT = 50;
const POSTS_PER_WINDOW = 5;
const REPORTS_PER_WINDOW = 20;
const WINDOW_SECONDS = 600;
const COMMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Trimmed, whitespace-collapsed body, or null when it is empty or too long.
function cleanBody(value) {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  return text.length >= 1 && text.length <= MAX_LENGTH ? text : null;
}

// First word of the author's name only, or "Anonymous" when they stay anonymous.
function authorName({ name, anonymous } = {}) {
  if (anonymous) return "Anonymous";
  const first = typeof name === "string" ? name.trim().split(/\s+/)[0].slice(0, 40) : "";
  return first || "Anonymous";
}

function publicComment(comment, author, viewerId) {
  return { id: comment.id, body: comment.body, createdAt: comment.createdAt, authorName: authorName(author),
    mine: Boolean(viewerId) && comment.userId === viewerId };
}

async function list(req, res, problemId) {
  if (!ID_PATTERN.test(problemId)) return fail(res, 400, "invalid_problem_id");
  const [comments, viewer] = await Promise.all([data.listComments(problemId, LIST_LIMIT), auth.currentUser(req)]);
  const authors = await data.commentAuthors([...new Set(comments.map((comment) => comment.userId))]);
  send(res, 200, { comments: comments.map((comment) => publicComment(comment, authors.get(comment.userId), viewer?.id)) });
}

async function create(req, res, user, body) {
  const { problemId } = body;
  if (typeof problemId !== "string" || !ID_PATTERN.test(problemId)) return fail(res, 400, "invalid_problem_id");
  const text = cleanBody(body.body);
  if (!text) return fail(res, 400, "invalid_body");
  const [userOk, ipOk] = await Promise.all([
    store.underLimit(`comments:user:${user.id}`, POSTS_PER_WINDOW, WINDOW_SECONDS),
    store.underLimit(`comments:ip:${clientIp(req)}`, POSTS_PER_WINDOW, WINDOW_SECONDS)
  ]);
  if (!userOk || !ipOk) return fail(res, 429, "rate_limited");
  if (!await findById(problemId)) return fail(res, 404, "problem_not_found");
  const comment = await data.insertComment(problemId, user.id, text);
  send(res, 201, { comment: publicComment(comment,
    { name: user.name, anonymous: user.preferences.anonymousSpotter }, user.id) });
}

module.exports = async (req, res) => {
  if (!allowMethods(req, res, ["GET", "POST"])) return;
  if (!data.enabled || !store.configured()) return fail(res, 503, "storage_unavailable");
  if (req.method === "GET") {
    const query = new URL(req.url, "http://x").searchParams;
    const problemId = query.get("problemId");
    if (problemId !== null) return list(req, res, problemId);
    const ids = query.get("ids")?.split(",");
    if (!ids || ids.length > MAX_BATCH || ids.some((id) => !ID_PATTERN.test(id))) return fail(res, 400, "invalid_ids");
    return send(res, 200, { counts: await data.countComments([...new Set(ids)]) });
  }

  if (!checkMutation(req, res)) return;
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const user = await auth.currentUser(req);
  if (body.action === undefined) {
    if (!user) return fail(res, 401, "sign_in_required");
    return create(req, res, user, body);
  }
  if (typeof body.commentId !== "string" || !COMMENT_ID.test(body.commentId)) return fail(res, 400, "invalid_comment_id");
  const commentId = body.commentId.toLowerCase();
  if (body.action === "delete") {
    if (!user) return fail(res, 401, "sign_in_required");
    if (!await data.softDeleteComment(commentId, user.id)) return fail(res, 404, "comment_not_found");
    return send(res, 200, { deleted: true });
  }
  if (body.action === "report") {
    const { browserId } = body;
    if (!user && (typeof browserId !== "string" || !BROWSER_ID.test(browserId))) return fail(res, 400, "invalid_browser_id");
    if (!(await store.underLimit(`comment-reports:${clientIp(req)}`, REPORTS_PER_WINDOW, WINDOW_SECONDS))) {
      return fail(res, 429, "rate_limited");
    }
    const reported = await data.reportComment(commentId, user ? `user:${user.id}` : `browser:${browserId.toLowerCase()}`);
    if (reported === null) return fail(res, 404, "comment_not_found");
    return send(res, 200, { reported });
  }
  fail(res, 400, "invalid_action");
};

module.exports.cleanBody = cleanBody;
module.exports.authorName = authorName;
module.exports.MAX_LENGTH = MAX_LENGTH;
