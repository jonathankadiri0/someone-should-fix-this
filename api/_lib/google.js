"use strict";

const crypto = require("node:crypto");

const STATE_COOKIE = "ssft_oauth";
const STATE_PATH = "/api/auth/google";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

function configured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function origin(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
  return `${String(proto).split(",")[0]}://${host}`;
}

function redirectUri(req) {
  return `${origin(req)}/api/auth/google/callback`;
}

// Only same-site paths, so the callback can't be used as an open redirect. Parsing like a browser does
// (which drops tabs/newlines and treats "\\" as "/") catches tricks such as "/\t/evil.example".
function safeReturn(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 2000 || /[\u0000-\u001f\\]/.test(value)) return "/";
  try {
    const url = new URL(value, "https://same.invalid");
    const path = url.pathname + url.search + url.hash;
    return url.origin === "https://same.invalid" && path.length <= 200 ? path : "/";
  } catch {
    return "/";
  }
}

// Adds auth_error to the query part, keeping any #fragment after it.
function withAuthError(path, code) {
  const url = new URL(safeReturn(path), "https://same.invalid");
  url.searchParams.set("auth_error", code);
  return url.pathname + url.search + url.hash;
}

function b64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

function authorizeUrl(req, state, verifier) {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(req),
    response_type: "code",
    scope: "openid profile",
    state,
    code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    prompt: "select_account"
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

// The ID token comes straight from Google's token endpoint over TLS, so its claims are checked
// rather than its signature (OpenID Connect Core 3.1.3.7).
async function exchangeCode(req, code, verifier) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri(req),
      grant_type: "authorization_code",
      code_verifier: verifier
    }),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error(`Google token ${res.status}`);
  const { id_token: idToken } = await res.json();
  const claims = JSON.parse(Buffer.from(String(idToken).split(".")[1] || "", "base64url").toString("utf8"));
  if (claims.aud !== process.env.GOOGLE_CLIENT_ID || !ISSUERS.includes(claims.iss) ||
      !(claims.exp * 1000 > Date.now()) || !claims.sub) {
    throw new Error("Google ID token rejected");
  }
  const givenName = typeof claims.given_name === "string" ? claims.given_name.trim() : "";
  return { subject: String(claims.sub), name: givenName || claims.name || null, givenName };
}

module.exports = { STATE_COOKIE, STATE_PATH, configured, safeReturn, withAuthError, b64url, authorizeUrl, exchangeCode };
