"use strict";

const crypto = require("node:crypto");
const store = require("./store");
const auth = require("./auth");
const signupCard = require("./signup-card");
const resend = require("./resend");
const emailStore = require("./email-store");
const follows = require("./follows");
const funnel = require("./funnel");
const { BROWSER_ID } = require("./engagement");
const { allowMethods, checkMutation, clientIp, fail, readJsonOrFail, send } = require("./http");
const { origin, safeReturn, withAuthError, redirect } = require("./oauth");

const TOKEN_SECONDS = 15 * 60;
const RATE_WINDOW_SECONDS = 60 * 60;
const SUBJECT = "Your sign-in link for Someone Should Fix This";
const FOLLOW_SUBJECT = "Confirm: tell me when someone fixes this";
const CALLBACK_PATH = "/api/auth/email/callback";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CANONICAL_HOST = "www.someoneshouldfix.com";
const SITE_HOSTS = new Set([CANONICAL_HOST, "someoneshouldfix.com", "ssft-preview.vercel.app"]);

function configured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.AUTH_EMAIL_FROM);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email) ? email : null;
}

function emailOrigin(req) {
  try {
    const url = new URL(origin(req));
    if (SITE_HOSTS.has(url.host)) return `https://${url.host}`;
    if (!process.env.VERCEL && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
        ["http:", "https:"].includes(url.protocol)) return url.origin;
  } catch {}
  return `https://${CANONICAL_HOST}`;
}

async function deliver(email, token, linkOrigin, fixAlerts) {
  const link = `${linkOrigin}${CALLBACK_PATH}?token=${token}`;
  if (fixAlerts) {
    return resend.sendEmail({
      from: process.env.AUTH_EMAIL_FROM,
      to: [email],
      subject: FOLLOW_SUBJECT,
      html: `<h1>One tap and you’re set</h1><p>Confirm your email and we’ll tell you when someone builds a fix for the problems you’d pay for. It also signs you in, so your reactions and streak are saved.</p><p><a style="display:inline-block;border-radius:8px;padding:12px 20px;background:#5b21b6;color:white;text-decoration:none" href="${link}">Confirm and sign in</a></p><p>This link expires in 15 minutes and can only be used once. If you didn’t ask for this, you can ignore this email.</p>`,
      text: `${FOLLOW_SUBJECT}\n\nWe’ll tell you when someone builds a fix for the problems you’d pay for. Confirm and sign in: ${link}\n\nThis link expires in 15 minutes and can only be used once. If you didn’t ask for this, you can ignore this email.`
    });
  }
  await resend.sendEmail({
    from: process.env.AUTH_EMAIL_FROM,
    to: [email],
    subject: SUBJECT,
    html: `<h1>${SUBJECT}</h1><p><a style="display:inline-block;border-radius:8px;padding:12px 20px;background:#5b21b6;color:white;text-decoration:none" href="${link}">Sign in</a></p><p>This link expires in 15 minutes and can only be used once. If you didn’t request it, you can ignore this email.</p>`,
    text: `${SUBJECT}\n\nSign in: ${link}\n\nThis link expires in 15 minutes and can only be used once. If you didn’t request it, you can ignore this email.`
  });
}

async function requestLink(req, res) {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const email = normalizeEmail(body.email);
  if (!email) return fail(res, 400, "invalid_email");
  const weeklyOptIn = body.weeklyOptIn === true;
  const timezone = emailStore.validTimezone(body.timezone) ? body.timezone : null;
  const fixAlerts = body.fixAlerts === true;
  const followIds = fixAlerts ? follows.cleanIds(body.followIds) : [];

  const subject = sha256(email);
  if (await store.underLimit(`auth:email:ip:${clientIp(req)}`, 20, RATE_WINDOW_SECONDS) &&
      await store.underLimit(`auth:email:address:${subject}`, 5, RATE_WINDOW_SECONDS)) {
    const token = crypto.randomBytes(32).toString("base64url");
    await store.redis("SET", `auth:email:token:${sha256(token)}`, JSON.stringify({
      subject,
      returnTo: safeReturn(body.return),
      ...(weeklyOptIn || fixAlerts ? { email } : {}),
      ...(weeklyOptIn ? { weeklyOptIn: true } : {}),
      ...(fixAlerts ? { fixAlerts: true, followIds } : {}),
      ...(timezone ? { timezone } : {})
    }), "EX", TOKEN_SECONDS);
    try {
      await deliver(email, token, emailOrigin(req), fixAlerts);
      if (fixAlerts && typeof body.browserId === "string" && BROWSER_ID.test(body.browserId)) {
        await funnel.track(["ask_email"], body.browserId.toLowerCase());
      }
    } catch {
      console.error("Email sign-in: delivery failed");
    }
  }
  send(res, 202, { message: "Check your inbox" });
}

function confirmSignIn(res, token, signedIn) {
  const nonce = crypto.randomBytes(16).toString("base64");
  res.statusCode = 200;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Referrer-Policy", "origin");
  res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
  res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#6450a5" data-dark="#2b2142">
  <title>Sign in · Someone Should Fix This</title>
  <link rel="stylesheet" href="/legal.css">
  <script nonce="${nonce}">try { if (localStorage.getItem("ssft:theme") === "dark") document.documentElement.dataset.theme = "dark"; } catch {}</script>
  <script src="/theme.js" defer></script>
  <style nonce="${nonce}">
    .confirmation { width: min(28rem, calc(100% - 32px)); margin: clamp(16px, 10vh, 96px) auto; padding: clamp(20px, 6vw, 32px); border: 1px solid var(--border); border-top: 3px solid var(--accent); border-radius: 20px; background: #fff; }
    [data-theme="dark"] .confirmation { background: #281f34; }
    .confirmation h1 { margin: 24px 0 12px; }
    .submit { width: 100%; min-height: 48px; padding: 12px 20px; border: 0; border-radius: 9px; background: #5b21b6; color: #fff; font: inherit; font-weight: 700; cursor: pointer; }
    [data-theme="dark"] .submit { background: #c9b4fa; color: #201237; }
    .submit:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
  </style>
</head>
<body>
  <main class="confirmation">
    <header class="legal-header">
      <a class="wordmark" href="/">Someone Should Fix This</a>
      <button class="theme-toggle" type="button" aria-label="Dark mode" aria-pressed="false" title="Dark mode" hidden></button>
    </header>
    <h1>Confirm your sign-in</h1>
    <p>Only continue if you asked for this link.</p>
    ${signedIn ? "<p>Continuing signs you out of your current account in this browser.</p>" : ""}
    <form method="post" action="${CALLBACK_PATH}">
      <input type="hidden" name="token" value="${token}">
      <button class="submit" type="submit">Sign in</button>
    </form>
  </main>
</body>
</html>`);
}

async function readFormToken(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body.token;
  let body = req.body ? String(req.body) : "";
  if (!req.body) {
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1024) return null;
    }
  }
  const tokens = new URLSearchParams(body).getAll("token");
  return tokens.length === 1 ? tokens[0] : null;
}

async function finish(req, res, query) {
  if (!allowMethods(req, res, ["GET", "POST"])) return;
  if (req.method === "GET") {
    const token = query.get("token") || "";
    return confirmSignIn(res, TOKEN_PATTERN.test(token) ? token : "", Boolean(await auth.currentUser(req)));
  }
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.headers.origin !== origin(req) || !/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
    return fail(res, 403, "bad_origin");
  }
  const token = await readFormToken(req);
  const invalid = () => redirect(res, withAuthError("/", "email_link_invalid"));
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return invalid();
  const stored = await store.redis("EVAL", `
    local current = redis.call("GET", KEYS[1])
    if current then redis.call("DEL", KEYS[1]) end
    return current
  `, 1, `auth:email:token:${sha256(token)}`);
  if (!stored) return invalid();
  const { subject, returnTo, email, weeklyOptIn, timezone, fixAlerts, followIds } = JSON.parse(stored);
  const userId = await auth.upsertUser({ provider: "email", subject });
  if (timezone) {
    try { await emailStore.saveUserTimezone(userId, timezone); } catch {}
  }
  if (weeklyOptIn && email) {
    try {
      await emailStore.upsertSubscriber({
        email,
        userId,
        subscribedWeekly: true,
        confirmed: true,
        timezone,
        consentGivenAt: new Date().toISOString()
      });
    } catch {}
  }
  if (fixAlerts && email) {
    try {
      // The link proves the address, so there is no second confirmation email.
      const subscriber = await emailStore.upsertSubscriber({ email, userId, confirmed: true, timezone,
        consentGivenAt: new Date().toISOString() });
      await follows.follow(subscriber.id, follows.cleanIds(followIds));
      await funnel.track(["followed"], userId);
    } catch (error) { console.error("Fix alerts could not be saved", error.message); }
  }
  await auth.startSession(res, userId);
  redirect(res, await signupCard.completed(safeReturn(returnTo), "email"));
}

module.exports = { configured, requestLink, finish };
