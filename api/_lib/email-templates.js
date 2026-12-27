"use strict";

const crypto = require("node:crypto");

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

function withUtm(url, medium, campaign) {
  const hashIndex = url.indexOf("#");
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : url.slice(hashIndex);
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}utm_source=email&utm_medium=${encodeURIComponent(medium)}&utm_campaign=${encodeURIComponent(campaign)}${hash}`;
}

function reactionSummary(counts) {
  if (!counts) return "";
  const parts = [];
  if (counts.haveThisToo) parts.push(`${counts.haveThisToo} same here`);
  if (counts.like) parts.push(`${counts.like} would pay`);
  if (counts.repost) parts.push(`${counts.repost} shared`);
  return parts.join(" · ");
}

const DARK_EMAIL_CSS = `
    :root { color-scheme: light dark; supported-color-schemes: light dark; }
    @media (prefers-color-scheme: dark) {
      body, .em-bg { background: #2b2142 !important; color: #f3edf7 !important; }
      .em-card { background: #1c1724 !important; border-color: #493e57 !important; }
      .em-header { background: #2b2142 !important; border-bottom: 1px solid #493e57 !important; }
      .em-eyebrow { color: #c9b4fa !important; }
      .em-heading, .em-ink { color: #f3edf7 !important; }
      .em-muted { color: #cfc6df !important; }
      .em-subtle { color: #a79cbe !important; }
      .em-callout { background: #261e36 !important; border-color: #493e57 !important; border-left-color: #c9b4fa !important; }
      .em-accent, .em-link { color: #c9b4fa !important; }
      .em-btn-bg { background: #c9b4fa !important; }
      .em-btn-link { color: #1c1724 !important; }
      .em-btn-outline { border-color: #c9b4fa !important; }
      .em-btn-outline-link { color: #c9b4fa !important; }
      .em-divider { border-top-color: #362c47 !important; }
      .em-footer { background: #16111e !important; border-top-color: #362c47 !important; color: #a79cbe !important; }
    }
    [data-ogsc] .em-bg, [data-ogsb] .em-bg { background: #2b2142 !important; color: #f3edf7 !important; }
    [data-ogsc] .em-card, [data-ogsb] .em-card { background: #1c1724 !important; border-color: #493e57 !important; }
    [data-ogsc] .em-header, [data-ogsb] .em-header { background: #2b2142 !important; }
    [data-ogsc] .em-eyebrow, [data-ogsc] .em-accent, [data-ogsc] .em-link { color: #c9b4fa !important; }
    [data-ogsc] .em-heading, [data-ogsc] .em-ink { color: #f3edf7 !important; }
    [data-ogsc] .em-muted { color: #cfc6df !important; }
    [data-ogsc] .em-subtle { color: #a79cbe !important; }
    [data-ogsc] .em-callout, [data-ogsb] .em-callout { background: #261e36 !important; border-color: #493e57 !important; border-left-color: #c9b4fa !important; }
    [data-ogsc] .em-btn-bg, [data-ogsb] .em-btn-bg { background: #c9b4fa !important; }
    [data-ogsc] .em-btn-link { color: #1c1724 !important; }
    [data-ogsc] .em-btn-outline { border-color: #c9b4fa !important; }
    [data-ogsc] .em-btn-outline-link { color: #c9b4fa !important; }
    [data-ogsc] .em-footer, [data-ogsb] .em-footer { background: #16111e !important; border-top-color: #362c47 !important; color: #a79cbe !important; }
    [data-preview-theme="dark"] body, [data-preview-theme="dark"] .em-bg { background: #2b2142 !important; color: #f3edf7 !important; }
    [data-preview-theme="dark"] .em-card { background: #1c1724 !important; border-color: #493e57 !important; }
    [data-preview-theme="dark"] .em-header { background: #2b2142 !important; border-bottom: 1px solid #493e57 !important; }
    [data-preview-theme="dark"] .em-eyebrow { color: #c9b4fa !important; }
    [data-preview-theme="dark"] .em-heading, [data-preview-theme="dark"] .em-ink { color: #f3edf7 !important; }
    [data-preview-theme="dark"] .em-muted { color: #cfc6df !important; }
    [data-preview-theme="dark"] .em-subtle { color: #a79cbe !important; }
    [data-preview-theme="dark"] .em-callout { background: #261e36 !important; border-color: #493e57 !important; border-left-color: #c9b4fa !important; }
    [data-preview-theme="dark"] .em-accent, [data-preview-theme="dark"] .em-link { color: #c9b4fa !important; }
    [data-preview-theme="dark"] .em-btn-bg { background: #c9b4fa !important; }
    [data-preview-theme="dark"] .em-btn-link { color: #1c1724 !important; }
    [data-preview-theme="dark"] .em-btn-outline { border-color: #c9b4fa !important; }
    [data-preview-theme="dark"] .em-btn-outline-link { color: #c9b4fa !important; }
    [data-preview-theme="dark"] .em-divider { border-top-color: #362c47 !important; }
    [data-preview-theme="dark"] .em-footer { background: #16111e !important; border-top-color: #362c47 !important; color: #a79cbe !important; }
    [data-preview-theme="light"] body, [data-preview-theme="light"] .em-bg { background: #f4f1fa !important; color: #1c1530 !important; }
    [data-preview-theme="light"] .em-card { background: #ffffff !important; border-color: #e5ddf7 !important; }
    [data-preview-theme="light"] .em-header { background: #6450a5 !important; border-bottom: 0 !important; }
    [data-preview-theme="light"] .em-eyebrow { color: #ddd2ff !important; }
    [data-preview-theme="light"] .em-heading { color: #ffffff !important; }
    [data-preview-theme="light"] .em-ink { color: #1c1530 !important; }
    [data-preview-theme="light"] .em-muted { color: #554c6e !important; }
    [data-preview-theme="light"] .em-subtle { color: #6b6480 !important; }
    [data-preview-theme="light"] .em-callout { background: #f7f3ff !important; border-color: #dfd3fa !important; border-left-color: #5b21b6 !important; }
    [data-preview-theme="light"] .em-accent, [data-preview-theme="light"] .em-link { color: #5b21b6 !important; }
    [data-preview-theme="light"] .em-btn-bg { background: #5b21b6 !important; }
    [data-preview-theme="light"] .em-btn-link { color: #ffffff !important; }
    [data-preview-theme="light"] .em-btn-outline { border-color: #6450a5 !important; }
    [data-preview-theme="light"] .em-btn-outline-link { color: #5b21b6 !important; }
    [data-preview-theme="light"] .em-divider { border-top-color: #eee8fa !important; }
    [data-preview-theme="light"] .em-footer { background: #faf8ff !important; border-top-color: #eee8fa !important; color: #6b6480 !important; }`;

function emailShell({ preheader, eyebrow, heading, bodyHtml, footerHtml }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${escapeHtml(heading)}</title>
  <style>${DARK_EMAIL_CSS}
  </style>
</head>
<body class="em-bg" style="margin:0;padding:0;background:#f4f1fa;font-family:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1530;-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(preheader || "")}</div>
  <table role="presentation" class="em-bg" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1fa;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" class="em-card" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid #e5ddf7;">
          <tr>
            <td class="em-header" style="background:#6450a5;padding:26px 28px;color:#ffffff;">
              <div class="em-eyebrow" style="font-size:12px;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:#ddd2ff;">${escapeHtml(eyebrow)}</div>
              <h1 class="em-heading" style="margin:8px 0 0;font-size:26px;font-weight:800;line-height:1.15;color:#ffffff;letter-spacing:-0.02em;">${escapeHtml(heading)}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td class="em-footer" style="padding:18px 28px 24px;background:#faf8ff;border-top:1px solid #eee8fa;font-size:12px;line-height:1.6;color:#6b6480;">
              ${footerHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderConfirmEmail({ origin, confirmUrl, unsubscribeUrl }) {
  const subject = "Confirm your weekly digest from Someone Should Fix This";
  const bodyHtml = `
    <p class="em-ink" style="margin:0 0 14px;font-size:16px;line-height:1.55;color:#1c1530;">
      One quick click to confirm you'd like the <strong>5 hottest business problems</strong> delivered every Monday morning.
    </p>
    <p class="em-muted" style="margin:0 0 24px;font-size:14px;line-height:1.55;color:#554c6e;">
      We only send what you asked for, and you can unsubscribe in one click at any time.
    </p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
      <tr>
        <td class="em-btn-bg" style="border-radius:999px;background:#5b21b6;">
          <a class="em-btn-link" href="${escapeHtml(confirmUrl)}" style="display:inline-block;padding:14px 28px;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;">Confirm subscription &rarr;</a>
        </td>
      </tr>
    </table>
    <p class="em-subtle" style="margin:0;font-size:13px;line-height:1.5;color:#6b6480;">
      Didn't ask for this? You can safely ignore this email and you won't be subscribed.
    </p>`;
  const footerHtml = `
    Sent by <a class="em-link" href="${escapeHtml(origin)}" style="color:#5b21b6;text-decoration:none;font-weight:600;">Someone Should Fix This</a>.<br>
    ${unsubscribeUrl ? `<a class="em-link" href="${escapeHtml(unsubscribeUrl)}" style="color:#5b21b6;text-decoration:underline;">Manage email preferences</a>` : ""}`;
  const html = emailShell({
    preheader: "Confirm your subscription to get the 5 hottest problems every Monday.",
    eyebrow: "Someone Should Fix This",
    heading: "Confirm your weekly digest",
    bodyHtml,
    footerHtml
  });
  const text = [
    "Confirm your weekly digest from Someone Should Fix This",
    "",
    "One quick click to confirm you'd like the 5 hottest business problems delivered every Monday morning:",
    confirmUrl,
    "",
    "Didn't ask for this? Ignore this email and you won't be subscribed."
  ].join("\n");
  return { subject, html, text };
}

function renderWeeklyDigestEmail({ origin, weekLabel, campaignKey, featured, topProblems, unsubscribeUrl }) {
  const safeOrigin = String(origin || "https://www.someoneshouldfix.com").replace(/\/$/, "");
  const featuredItem = featured || topProblems[0] || null;
  const subject = featuredItem
    ? `Problem of the Week: ${featuredItem.problem.text.slice(0, 72)}${featuredItem.problem.text.length > 72 ? "…" : ""}`
    : "This week's 5 hottest problems · Someone Should Fix This";

  const featuredLink = featuredItem ? withUtm(`${safeOrigin}/p/${featuredItem.problem.id}`, "weekly", campaignKey) : withUtm(`${safeOrigin}/`, "weekly", campaignKey);
  const featuredMeta = featuredItem ? reactionSummary(featuredItem.counts) : "";

  const featuredHtml = featuredItem ? `
    <table role="presentation" class="em-callout" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 26px;background:#f7f3ff;border:1px solid #dfd3fa;border-left:4px solid #5b21b6;border-radius:14px;">
      <tr>
        <td style="padding:20px 22px;">
          <div class="em-accent" style="font-size:11px;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;color:#5b21b6;">Problem of the Week</div>
          <p class="em-ink" style="margin:10px 0 12px;font-size:20px;font-weight:700;line-height:1.35;color:#1c1530;">
            ${escapeHtml(featuredItem.problem.text)}
          </p>
          ${featuredMeta ? `<p class="em-muted" style="margin:0 0 16px;font-size:13px;color:#554c6e;">${escapeHtml(featuredMeta)}</p>` : ""}
          <table role="presentation" cellpadding="0" cellspacing="0">
            <tr>
              <td class="em-btn-bg" style="border-radius:999px;background:#5b21b6;">
                <a class="em-btn-link" href="${escapeHtml(featuredLink)}" style="display:inline-block;padding:11px 20px;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;">Open this problem &rarr;</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>` : "";

  const listHtml = topProblems.map((item, idx) => {
    const link = withUtm(`${safeOrigin}/p/${item.problem.id}`, "weekly", campaignKey);
    const meta = reactionSummary(item.counts);
    return `
      <tr>
        <td${idx > 0 ? ' class="em-divider"' : ""} style="padding:14px 0;${idx > 0 ? "border-top:1px solid #eee8fa;" : ""}">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td class="em-accent" width="32" valign="top" style="font-size:15px;font-weight:800;color:#6450a5;padding-top:2px;">${idx + 1}.</td>
              <td valign="top">
                <a class="em-ink" href="${escapeHtml(link)}" style="font-size:15px;font-weight:600;line-height:1.45;color:#1c1530;text-decoration:none;display:block;">${escapeHtml(item.problem.text)}</a>
                ${meta ? `<div class="em-subtle" style="margin-top:4px;font-size:12px;color:#6b6480;">${escapeHtml(meta)}</div>` : ""}
              </td>
            </tr>
          </table>
        </td>
      </tr>`;
  }).join("");

  const exploreLink = withUtm(`${safeOrigin}/#top-problems`, "weekly", campaignKey);
  const bodyHtml = `
    <p class="em-muted" style="margin:0 0 20px;font-size:15px;line-height:1.55;color:#554c6e;">
      Here are the real-world business problems people connected with most over the past 7 days. See one you could fix?
    </p>
    ${featuredHtml}
    <div class="em-subtle" style="font-size:12px;font-weight:800;letter-spacing:0.09em;text-transform:uppercase;color:#6b6480;margin:0 0 6px;">Top 5 this week</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
      ${listHtml}
    </table>
    <table role="presentation" cellpadding="0" cellspacing="0">
      <tr>
        <td class="em-btn-outline" style="border-radius:999px;border:1.5px solid #6450a5;">
          <a class="em-btn-outline-link" href="${escapeHtml(exploreLink)}" style="display:inline-block;padding:11px 22px;color:#5b21b6;font-size:14px;font-weight:700;text-decoration:none;">Browse the full shuffle &rarr;</a>
        </td>
      </tr>
    </table>`;

  const footerHtml = `
    You're receiving this because you opted in to the weekly digest on Someone Should Fix This.<br>
    <a class="em-link" href="${escapeHtml(unsubscribeUrl)}" style="color:#5b21b6;text-decoration:underline;">Unsubscribe or manage email preferences</a>`;

  const html = emailShell({
    preheader: featuredItem ? featuredItem.problem.text : "This week's 5 hottest business problems.",
    eyebrow: `Weekly Digest${weekLabel ? ` · ${weekLabel}` : ""}`,
    heading: "The 5 hottest problems this week",
    bodyHtml,
    footerHtml
  });

  const textLines = [
    `Someone Should Fix This — Weekly Digest${weekLabel ? ` (${weekLabel})` : ""}`,
    "",
    ...(featuredItem ? [
      "PROBLEM OF THE WEEK",
      featuredItem.problem.text,
      featuredLink,
      ""
    ] : []),
    "TOP 5 THIS WEEK",
    ...topProblems.map((item, idx) => `${idx + 1}. ${item.problem.text}\n   ${withUtm(`${safeOrigin}/p/${item.problem.id}`, "weekly", campaignKey)}`),
    "",
    `Browse more: ${exploreLink}`,
    "",
    `Manage preferences or unsubscribe: ${unsubscribeUrl}`
  ];

  return { subject, html, text: textLines.join("\n") };
}

function renderStreakReminderEmail({ origin, streak, campaignKey, unsubscribeUrl }) {
  const safeOrigin = String(origin || "https://www.someoneshouldfix.com").replace(/\/$/, "");
  const count = Math.max(1, Number(streak) || 3);
  const subject = `Your 🔥 ${count}-day streak ends at midnight – spot one problem to keep it.`;
  const ctaUrl = withUtm(`${safeOrigin}/`, "streak", campaignKey);

  const bodyHtml = `
    <table role="presentation" class="em-callout" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;background:#f7f3ff;border:1px solid #dfd3fa;border-radius:14px;">
      <tr>
        <td style="padding:20px 22px;">
          <p class="em-ink" style="margin:0;font-size:19px;font-weight:700;line-height:1.35;color:#1c1530;">
            ${escapeHtml(subject)}
          </p>
        </td>
      </tr>
    </table>
    <p class="em-muted" style="margin:0 0 24px;font-size:15px;line-height:1.55;color:#554c6e;">
      It only takes one swipe to keep your run going. Jump in, see what people are spotting today, and keep your streak alive.
    </p>
    <table role="presentation" cellpadding="0" cellspacing="0">
      <tr>
        <td class="em-btn-bg" style="border-radius:999px;background:#5b21b6;">
          <a class="em-btn-link" href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:14px 28px;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;">Spot a problem &rarr;</a>
        </td>
      </tr>
    </table>`;

  const footerHtml = `
    You're receiving this because you enabled streak reminders on Someone Should Fix This.<br>
    <a class="em-link" href="${escapeHtml(unsubscribeUrl)}" style="color:#5b21b6;text-decoration:underline;">Unsubscribe or manage email preferences</a>`;

  const html = emailShell({
    preheader: `One quick swipe before midnight keeps your ${count}-day streak going.`,
    eyebrow: "Someone Should Fix This",
    heading: "Keep your streak alive 🔥",
    bodyHtml,
    footerHtml
  });

  const text = [
    subject,
    "",
    "It only takes one swipe to keep your run going.",
    "",
    `Spot a problem: ${ctaUrl}`,
    "",
    `Manage preferences or unsubscribe: ${unsubscribeUrl}`
  ].join("\n");

  return { subject, html, text };
}

function brandedPage({ title, bodyHtml }) {
  const nonce = crypto.randomBytes(16).toString("base64");
  const csp = `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#6450a5" data-dark="#2b2142">
  <title>${escapeHtml(title)} · Someone Should Fix This</title>
  <link rel="stylesheet" href="/legal.css">
  <script nonce="${nonce}">try { var t = localStorage.getItem("ssft:theme"); if (t === "dark" || (!t && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches)) document.documentElement.dataset.theme = "dark"; } catch {}</script>
  <script src="/theme.js" defer></script>
  <style nonce="${nonce}">
    .card { width: min(30rem, calc(100% - 32px)); margin: clamp(16px, 10vh, 96px) auto; padding: clamp(20px, 6vw, 32px); border: 1px solid var(--border); border-top: 3px solid var(--accent); border-radius: 20px; background: #fff; }
    [data-theme="dark"] .card { background: #281f34; }
    .card h1 { margin: 22px 0 10px; font-size: clamp(22px, 5vw, 28px); }
    .pref-row { display: flex; align-items: flex-start; gap: 12px; padding: 14px 0; border-top: 1px solid var(--border); }
    .pref-row input[type="checkbox"] { width: 20px; height: 20px; margin-top: 2px; accent-color: #5b21b6; flex-shrink: 0; }
    .pref-row label { display: block; font-weight: 700; cursor: pointer; }
    .pref-row small { display: block; font-weight: 400; color: var(--muted); margin-top: 2px; }
    .actions { display: grid; gap: 10px; margin-top: 18px; }
    .btn { width: 100%; min-height: 46px; padding: 12px 20px; border: 0; border-radius: 999px; background: #5b21b6; color: #fff; font: inherit; font-weight: 700; cursor: pointer; text-align: center; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; }
    .btn.secondary { background: transparent; color: var(--ink); border: 1px solid var(--border); }
    [data-theme="dark"] .btn { background: #c9b4fa; color: #201237; }
    [data-theme="dark"] .btn.secondary { background: transparent; color: var(--ink); }
    .status { padding: 10px 14px; border-radius: 10px; background: #f3ecff; color: #3c1878; font-size: 14px; font-weight: 600; margin: 12px 0; }
    [data-theme="dark"] .status { background: rgba(201,180,250,.15); color: #ddd2ff; }
  </style>
</head>
<body>
  <main class="card">
    <header class="legal-header">
      <a class="wordmark" href="/">Someone Should Fix This</a>
      <button class="theme-toggle" type="button" aria-label="Dark mode" aria-pressed="false" title="Dark mode" hidden></button>
    </header>
    ${bodyHtml}
  </main>
</body>
</html>`;
  return { html, csp };
}

function button(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
      <tr>
        <td class="em-btn-bg" style="border-radius:999px;background:#5b21b6;">
          <a class="em-btn-link" href="${escapeHtml(href)}" style="display:inline-block;padding:14px 28px;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;">${escapeHtml(label)}</a>
        </td>
      </tr>
    </table>`;
}

function preferencesFooter(origin, unsubscribeUrl) {
  return `
    Sent by <a class="em-link" href="${escapeHtml(origin)}" style="color:#5b21b6;text-decoration:none;font-weight:600;">Someone Should Fix This</a>.<br>
    <a class="em-link" href="${escapeHtml(unsubscribeUrl)}" style="color:#5b21b6;text-decoration:underline;">Unsubscribe or manage email preferences</a>`;
}

function renderFollowConfirmEmail({ origin, confirmUrl, unsubscribeUrl }) {
  const subject = "Confirm: tell me when someone fixes this";
  const html = emailShell({
    preheader: "One tap and we'll tell you when someone builds a fix.",
    eyebrow: "Someone Should Fix This",
    heading: "One tap and you're set",
    bodyHtml: `
    <p class="em-ink" style="margin:0 0 24px;font-size:16px;line-height:1.55;color:#1c1530;">
      Confirm your email and we'll tell you when someone builds a fix for the problems you'd pay for.
    </p>
    ${button(confirmUrl, "Confirm my email")}
    <p class="em-subtle" style="margin:0;font-size:13px;line-height:1.5;color:#6b6480;">Didn't ask for this? Ignore this email and we won't write again.</p>`,
    footerHtml: preferencesFooter(origin, unsubscribeUrl)
  });
  const text = [subject, "", "We'll tell you when someone builds a fix for the problems you'd pay for. Confirm your email:", confirmUrl,
    "", "Didn't ask for this? Ignore this email and we won't write again."].join("\n");
  return { subject, html, text };
}

function renderFixAlertEmail({ origin, problem, link, unsubscribeUrl }) {
  const subject = "Someone is building a fix for a problem you'd pay for";
  const host = new URL(link).hostname.replace(/^www\./, "");
  const html = emailShell({
    preheader: problem.text,
    eyebrow: "You asked us to tell you",
    heading: "Someone is building a fix.",
    bodyHtml: `
    <p class="em-muted" style="margin:0 0 8px;font-size:14px;line-height:1.55;color:#554c6e;">You said you'd pay to fix this:</p>
    <p class="em-ink" style="margin:0 0 24px;font-size:20px;font-weight:700;line-height:1.35;color:#1c1530;">${escapeHtml(problem.text)}</p>
    ${button(link, `See it at ${host}`)}
    <p class="em-subtle" style="margin:0;font-size:13px;line-height:1.5;color:#6b6480;">This is made by an independent builder, not by us, so check it out before you pay for anything.</p>`,
    footerHtml: preferencesFooter(origin, unsubscribeUrl)
  });
  const text = ["Someone is building a fix for a problem you said you'd pay for:", "", problem.text, "", `See it: ${link}`, "",
    "This is made by an independent builder, not by us, so check it out before you pay for anything.", "",
    `Unsubscribe or manage email preferences: ${unsubscribeUrl}`].join("\n");
  return { subject, html, text };
}

function renderConfirmPage({ ok, alreadyConfirmed, unsubscribeUrl, fixAlerts }) {
  const bodyHtml = ok && fixAlerts ? `
    <h1>You're all set</h1>
    <p>We'll email you when someone builds a fix for the problems you'd pay for.</p>
    <div class="actions">
      <a class="btn" href="/">Back to the shuffle</a>
      <a class="btn secondary" href="${escapeHtml(unsubscribeUrl)}">Manage email preferences</a>
    </div>` : ok ? `
    <h1>${alreadyConfirmed ? "You're already subscribed" : "You're subscribed!"}</h1>
    <p>Every Monday morning we'll send you the 5 hottest real-world business problems spotted on Someone Should Fix This.</p>
    <div class="actions">
      <a class="btn" href="/">Back to the shuffle</a>
      ${unsubscribeUrl ? `<a class="btn secondary" href="${escapeHtml(unsubscribeUrl)}">Manage email preferences</a>` : ""}
    </div>` : `
    <h1>Link expired or invalid</h1>
    <p>This confirmation link has expired or has already been used. You can subscribe again anytime on the site.</p>
    <div class="actions"><a class="btn" href="/">Back to Someone Should Fix This</a></div>`;
  return brandedPage({ title: "Email confirmation", bodyHtml });
}

function renderUnsubscribePage({ subscriber, token, saved, unsubscribedAll, error, fixAlerts }) {
  if (!subscriber) {
    return brandedPage({
      title: "Email preferences",
      bodyHtml: `
        <h1>Invalid unsubscribe link</h1>
        <p>${escapeHtml(error || "We couldn't find an email subscription for this link.")}</p>
        <div class="actions"><a class="btn" href="/">Back to Someone Should Fix This</a></div>`
    });
  }
  const notice = unsubscribedAll
    ? `<div class="status">You've been unsubscribed from all emails.</div>`
    : saved
      ? `<div class="status">Your email preferences have been saved.</div>`
      : "";
  const bodyHtml = `
    <h1>Email preferences</h1>
    <p>Choose which emails you want to receive at <strong>${escapeHtml(subscriber.email)}</strong>. No sign-in needed.</p>
    ${notice}
    <form method="post" action="/api/email/unsubscribe?token=${encodeURIComponent(token)}">
      <div class="pref-row">
        <input id="pref-fix" type="checkbox" name="fix" value="1"${fixAlerts ? " checked" : ""}>
        <label for="pref-fix">Fix alerts<small>When someone builds a fix for a problem you'd pay for.</small></label>
      </div>
      <div class="pref-row">
        <input id="pref-weekly" type="checkbox" name="weekly" value="1"${subscriber.subscribedWeekly ? " checked" : ""}>
        <label for="pref-weekly">Problem of the Week<small>Top 5 problems every Monday morning.</small></label>
      </div>
      <div class="pref-row">
        <input id="pref-streak" type="checkbox" name="streak" value="1"${subscriber.subscribedStreak ? " checked" : ""}>
        <label for="pref-streak">Streak reminders<small>One evening nudge at 19:00 if your 3+ day streak is at risk.</small></label>
      </div>
      <div class="actions">
        <button class="btn" type="submit" name="action" value="save">Save preferences</button>
        <button class="btn secondary" type="submit" name="action" value="unsubscribe_all">Unsubscribe from all</button>
      </div>
    </form>`;
  return brandedPage({ title: "Email preferences", bodyHtml });
}

module.exports = {
  escapeHtml,
  withUtm,
  renderConfirmEmail,
  renderFollowConfirmEmail,
  renderFixAlertEmail,
  renderWeeklyDigestEmail,
  renderStreakReminderEmail,
  renderConfirmPage,
  renderUnsubscribePage
};
