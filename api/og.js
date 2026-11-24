"use strict";

const { allowMethods, fail, handler } = require("./_lib/http");
const { renderPng } = require("./_lib/og-card");
const { findById } = require("./_lib/problems");
const reactions = require("./_lib/reactions");
const store = require("./_lib/store");

async function engagementFor(id) {
  if (!store.configured()) return {};
  const counts = (await reactions.read([id]).catch(() => ({})))[id];
  if (!counts) return { incomplete: true };
  if (!(counts.like || counts.haveThisToo || counts.repost)) return { counts };
  const hot = await reactions.hot(5).catch(() => null);
  return { counts, hot: hot?.some(({ problem }) => problem.id === id), incomplete: !hot };
}

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET", "HEAD"])) return;
  const id = new URL(req.url, "http://x").searchParams.get("id");
  const problem = await findById(id);
  if (!problem) return fail(res, 404, "problem_not_found");

  const engagement = req.method === "HEAD" ? {} : await engagementFor(problem.id);
  const png = req.method === "HEAD" ? undefined : renderPng(problem.text, { ...engagement, spottedBy: problem.spottedBy });
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", engagement.incomplete ? "no-store" : "public, max-age=300");
  res.end(png);
});
