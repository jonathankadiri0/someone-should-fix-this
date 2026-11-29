"use strict";

const { allowMethods, fail, handler } = require("./_lib/http");
const { allowPublicRead } = require("./_lib/public-read");
const { renderPng, renderStoryPng } = require("./_lib/og-card");
const { findById, ID_PATTERN } = require("./_lib/problems");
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
  const params = new URL(req.url, "http://x").searchParams;
  const id = params.get("id");
  // format=story gives a 1080×1920 phone card; theme=dark matches the site's dark mode.
  const render = params.get("format") === "story" ? renderStoryPng : renderPng;
  const theme = params.get("theme") === "dark" ? "dark" : "light";
  if (!id || !ID_PATTERN.test(id)) return fail(res, 404, "problem_not_found");
  if (!await allowPublicRead(req, res, "og")) return;
  const problem = await findById(id);
  if (!problem) return fail(res, 404, "problem_not_found");

  const engagement = req.method === "HEAD" ? {} : await engagementFor(problem.id);
  const png = req.method === "HEAD" ? undefined : render(problem.text, { ...engagement, spottedBy: problem.spottedBy, theme });
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", engagement.incomplete ? "no-store" : "public, max-age=300, s-maxage=300");
  res.end(png);
});
