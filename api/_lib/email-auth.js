"use strict";

const crypto = require("node:crypto");
const store = require("./store");
const auth = require("./auth");
const { allowMethods, checkMutation, clientIp, fail, readJsonOrFail, send } = require("./http");
const { safeReturn, withAuthError, redirect } = require("./oauth");

const TOKEN_SECONDS = 15 * 60;
const RATE_WINDOW_SECONDS = 60 * 60;
const SUBJECT = "Your sign-in link for Someone Should Fix This";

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

async function deliver(email, token) {
  const link = `https://someoneshouldfix.com/api/auth/email/callback?token=${token}`;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: process.env.AUTH_EMAIL_FROM,
      to: [email],
      subject: SUBJECT,
      html: `<h1>${SUBJECT}</h1><p><a style="display:inline-block;border-radius:8px;padding:12px 20px;background:#5b21b6;color:white;text-decoration:none" href="${link}">Sign in</a></p><p>This link expires in 15 minutes and can only be used once. If you didn’t request it, you can ignore this email.</p>`,
      text: `${SUBJECT}\n\nSign in: ${link}\n\nThis link expires in 15 minutes and can only be used once. If you didn’t request it, you can ignore this email.`
    }),
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error(`Resend send failed (${response.status})`);
}

async function requestLink(req, res) {
  if (!allowMethods(req, res, ["POST"]) || !checkMutation(req, res)) return;
  const body = await readJsonOrFail(req, res);
  if (!body) return;
  const email = normalizeEmail(body.email);
  if (!email) return fail(res, 400, "invalid_email");

  const subject = sha256(email);
  if (await store.underLimit(`auth:email:ip:${clientIp(req)}`, 20, RATE_WINDOW_SECONDS) &&
      await store.underLimit(`auth:email:address:${subject}`, 5, RATE_WINDOW_SECONDS)) {
    const token = crypto.randomBytes(32).toString("base64url");
    await store.redis("SET", `auth:email:token:${sha256(token)}`, JSON.stringify({
      subject, returnTo: safeReturn(body.return)
    }), "EX", TOKEN_SECONDS);
    try {
      await deliver(email, token);
    } catch {
      console.error("Email sign-in: delivery failed");
    }
  }
  send(res, 202, { message: "Check your inbox" });
}

async function finish(req, res, query) {
  if (!allowMethods(req, res, ["GET"])) return;
  res.setHeader("Referrer-Policy", "no-referrer");
  const token = query.get("token") || "";
  const invalid = () => redirect(res, withAuthError("/", "email_link_invalid"));
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return invalid();
  const stored = await store.redis("EVAL", `
    local current = redis.call("GET", KEYS[1])
    if current then redis.call("DEL", KEYS[1]) end
    return current
  `, 1, `auth:email:token:${sha256(token)}`);
  if (!stored) return invalid();
  const { subject, returnTo } = JSON.parse(stored);
  const userId = await auth.upsertUser({ provider: "email", subject });
  await auth.startSession(res, userId);
  redirect(res, safeReturn(returnTo));
}

module.exports = { configured, requestLink, finish };
