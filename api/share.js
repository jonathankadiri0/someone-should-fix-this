"use strict";

const { allowMethods, handler } = require("./_lib/http");
const { allowPublicRead } = require("./_lib/public-read");
const { findById, ID_PATTERN } = require("./_lib/problems");

const SITE = "Someone Should Fix This";
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

function publicOrigin(req) {
  const fallback = "https://someone-should-fix-this.vercel.app";
  const host = req.headers.host;
  if (!host) return fallback;
  const local = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host);
  const scheme = local && req.headers["x-forwarded-proto"] !== "https" ? "http" : "https";
  try {
    return new URL(`${scheme}://${host}`).origin;
  } catch {
    return fallback;
  }
}

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET", "HEAD"])) return;
  const id = new URL(req.url, "http://x").searchParams.get("id");
  if (id && ID_PATTERN.test(id) && !await allowPublicRead(req, res, "share")) return;
  const problem = await findById(id);
  const title = problem ? SITE : "Problem not found";
  const statement = problem ? escapeHtml(problem.text) : "This problem is no longer available.";
  let meta = "";
  if (problem) {
    const origin = publicOrigin(req);
    const page = escapeHtml(`${origin}/p/${problem.id}`);
    const image = escapeHtml(`${origin}/api/og/${problem.id}`);
    meta = `
    <link rel="canonical" href="${page}">
    <meta name="description" content="${statement}">
    <meta property="og:type" content="website">
    <meta property="og:title" content="${title}">
    <meta property="og:description" content="${statement}">
    <meta property="og:url" content="${page}">
    <meta property="og:image" content="${image}">
    <meta property="og:image:type" content="image/png">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="${statement}">
    <meta name="twitter:card" content="summary_large_image">`;
  }

  res.statusCode = problem ? 200 : 404;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", problem ? "public, max-age=0, s-maxage=60" : "no-store");
  if (req.method === "HEAD") return res.end();
  res.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <meta name="theme-color" content="#ffffff" data-dark="#1c1724">
    <script>
      try {
        if (localStorage.getItem("ssft:theme") === "dark") {
          document.documentElement.dataset.theme = "dark";
          document.querySelector('meta[name="color-scheme"]').content = "dark";
          const themeColor = document.querySelector('meta[name="theme-color"]');
          themeColor.dataset.light = themeColor.content;
          themeColor.content = themeColor.dataset.dark;
        }
      } catch {}
    </script>
    <script src="/theme.js" defer></script>
    <title>${title}</title>${meta}
    <link rel="stylesheet" href="/style.css">
    <link rel="icon" href="/favicon.ico">
  </head>
  <body>
    <div class="page-shell">
      <header class="site-header">
        ${problem ? `<h1 class="wordmark" aria-label="${SITE}"><span>someone should fix this<span class="brand-period">.</span></span></h1>` : `<h1 class="wordmark">${title}</h1>`}
        <button class="theme-toggle" type="button" aria-label="Dark mode" aria-pressed="false" title="Dark mode" hidden></button>
      </header>
      <main class="main-content">
        <section class="problem-card" aria-label="Problem">
          ${problem?.spottedBy ? `<p class="problem-source">Spotted by ${escapeHtml(problem.spottedBy)}</p>` : ""}
          <p class="problem-statement">${statement}</p>
        </section>
        <nav class="navigation"><a href="/">Browse more problems</a></nav>
      </main>
    </div>
  </body>
</html>`);
});
