"use strict";

const { allowMethods, handler } = require("./_lib/http");
const { allowPublicRead } = require("./_lib/public-read");
const { findById, listIds, ID_PATTERN } = require("./_lib/problems");

const SITE = "Someone Should Fix This";
const TAGLINE = "Spotted on Someone Should Fix This: real business problems worth solving. Could you fix it?";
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

// Served from /sitemap.xml through a rewrite, so it doesn't use another serverless function slot.
async function sitemap(req, res) {
  const origin = publicOrigin(req);
  const ids = await listIds();
  const urls = [`${origin}/`, ...ids.map((id) => `${origin}/p/${id}`)];
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=3600");
  if (req.method === "HEAD") return res.end();
  res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((url) => `  <url><loc>${escapeHtml(url)}</loc></url>`).join("\n")}
</urlset>
`);
}

function shareLinks(page, text) {
  const message = `Someone should fix this: ${text}`;
  const enc = encodeURIComponent;
  return [
    ["WhatsApp", `https://wa.me/?text=${enc(`${message}\n${page}`)}`],
    ["LinkedIn", `https://www.linkedin.com/sharing/share-offsite/?url=${enc(page)}`],
    ["X", `https://twitter.com/intent/tweet?text=${enc(message)}&url=${enc(page)}`]
  ].map(([name, href]) => `<a class="share-option" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${name}</a>`).join("");
}

module.exports = handler(async (req, res) => {
  if (!allowMethods(req, res, ["GET", "HEAD"])) return;
  const params = new URL(req.url, "http://x").searchParams;
  if (params.has("_sitemap")) return sitemap(req, res);
  const id = params.get("id");
  if (id && ID_PATTERN.test(id) && !await allowPublicRead(req, res, "share")) return;
  const problem = await findById(id);
  const title = problem ? `${escapeHtml(problem.text)} | ${SITE}` : "Problem not found";
  const statement = problem ? escapeHtml(problem.text) : "This problem is no longer available.";
  const origin = publicOrigin(req);
  const rawPage = problem ? `${origin}/p/${problem.id}` : "";
  let meta = "";
  if (problem) {
    const page = escapeHtml(rawPage);
    const image = escapeHtml(`${origin}/api/og/${problem.id}`);
    meta = `
    <link rel="canonical" href="${page}">
    <meta name="description" content="${statement} ${escapeHtml(TAGLINE)}">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="${SITE}">
    <meta property="og:title" content="${statement}">
    <meta property="og:description" content="${escapeHtml(TAGLINE)}">
    <meta property="og:url" content="${page}">
    <meta property="og:image" content="${image}">
    <meta property="og:image:type" content="image/png">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="${statement}">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${statement}">
    <meta name="twitter:description" content="${escapeHtml(TAGLINE)}">
    <meta name="twitter:image" content="${image}">`;
  }

  res.statusCode = problem ? 200 : 404;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", problem ? "public, max-age=0, s-maxage=60" : "no-store");
  if (req.method === "HEAD") return res.end();
  res.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="color-scheme" content="light">
    <meta name="theme-color" content="#6450a5" data-dark="#2b2142">
    <link rel="manifest" href="/manifest.webmanifest">
    <link rel="apple-touch-icon" href="/assets/app/icon-180.png">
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
    <link rel="stylesheet" href="/app.css">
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
        ${problem ? `<section class="share-page-actions" aria-label="Share this problem">
          <div class="share-story">
            <img class="share-story-preview" id="share-story-preview" src="/api/og?id=${problem.id}&amp;format=story" alt="Phone-sized card for this problem" width="1080" height="1920">
            <div class="share-story-actions">
              <p class="share-story-title">Know someone who could fix this? Post it or send it to them.</p>
              <button class="next-button" id="share-image" type="button" hidden>Share image</button>
              <a class="share-option" id="save-image" href="/api/og?id=${problem.id}&amp;format=story" download="someone-should-fix-this.png">Save image</a>
            </div>
          </div>
          <div class="share-options">
            <button class="share-option" id="copy-share-link" type="button" data-url="${escapeHtml(rawPage)}">Copy link</button>
            ${shareLinks(rawPage, problem.text)}
          </div>
          <p class="engagement-message" id="copy-status" role="status"></p>
        </section>` : ""}
        <nav class="share-page-next" aria-label="Keep exploring">
          <a class="next-button" href="/">Browse more problems</a>
          <a class="text-link" href="/#top-problems">See today’s top problems <span aria-hidden="true">↗</span></a>
        </nav>
        <p class="share-page-about">Someone Should Fix This shows real business problems, one at a time, so you can build something people actually asked for.</p>
      </main>
    </div>
    ${problem ? `<script>
      (() => {
        const byId = (id) => document.getElementById(id);
        const status = byId("copy-status");
        const pageUrl = byId("copy-share-link").dataset.url;
        const dark = document.documentElement.dataset.theme === "dark";
        const imageUrl = "/api/og?id=${problem.id}&format=story&theme=" + (dark ? "dark" : "light");
        byId("share-story-preview").src = imageUrl;
        byId("save-image").href = imageUrl;
        byId("copy-share-link").addEventListener("click", async () => {
          try { await navigator.clipboard.writeText(pageUrl); status.textContent = "Link copied."; }
          catch { status.textContent = pageUrl; }
        });
        let file = null;
        const toJpeg = (blob) => createImageBitmap(blob).then((bitmap) => {
          const canvas = document.createElement("canvas");
          canvas.width = bitmap.width; canvas.height = bitmap.height;
          canvas.getContext("2d").drawImage(bitmap, 0, 0);
          return new Promise((resolve) => canvas.toBlob((jpeg) => resolve(jpeg || blob), "image/jpeg", 0.92));
        }).catch(() => blob);
        fetch(imageUrl).then((r) => r.ok ? r.blob() : Promise.reject()).then(toJpeg).then((blob) => {
          const jpeg = blob.type === "image/jpeg";
          const candidate = new File([blob], "someone-should-fix-this." + (jpeg ? "jpg" : "png"), { type: jpeg ? "image/jpeg" : "image/png" });
          if (navigator.canShare && navigator.canShare({ files: [candidate] })) { file = candidate; byId("share-image").hidden = false; }
        }).catch(() => {});
        byId("share-image").addEventListener("click", async () => {
          if (!file) return;
          const copied = navigator.clipboard ? navigator.clipboard.writeText(pageUrl).then(() => true, () => false) : Promise.resolve(false);
          try { await navigator.share({ files: [file] }); if (await copied) status.textContent = "Link copied. In your story, add a link sticker and paste it."; }
          catch (error) { if (error.name !== "AbortError") status.textContent = "Couldn’t open sharing. Try Save image instead."; }
        });
      })();
    </script>` : ""}
  </body>
</html>`);
});
