"use strict";

const crypto = require("node:crypto");
const { origin, b64url } = require("./oauth");

const STATE_COOKIE = "ssft_oauth";
const STATE_PATH = "/api/auth/google";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

function configured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function redirectUri(req) {
  return `${origin(req)}/api/auth/google/callback`;
}

function authorizeUrl(req, state, verifier, withEmail = false) {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(req),
    response_type: "code",
    scope: withEmail ? "openid email profile" : "openid profile",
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
  return { subject: String(claims.sub), name: givenName || claims.name || null, givenName,
    email: claims.email_verified === true && typeof claims.email === "string" ? claims.email : null };
}

module.exports = { STATE_COOKIE, STATE_PATH, configured, authorizeUrl, exchangeCode };
