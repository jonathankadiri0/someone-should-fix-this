"use strict";

const { origin } = require("./oauth");

const STATE_COOKIE = "ssft_github_oauth";
const STATE_PATH = "/api/auth/github";

function configured() {
  return Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
}

function redirectUri(req) {
  return `${origin(req)}/api/auth/github/callback`;
}

function authorizeUrl(req, state) {
  const params = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID,
    redirect_uri: redirectUri(req),
    state
  });
  return `https://github.com/login/oauth/authorize?${params}`;
}

async function exchangeCode(req, code) {
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GITHUB_CLIENT_ID,
      client_secret: process.env.GITHUB_CLIENT_SECRET,
      redirect_uri: redirectUri(req),
      code
    }),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error(`GitHub token exchange (${res.status})`);
  const { access_token: accessToken } = await res.json();
  if (typeof accessToken !== "string" || !accessToken) throw new Error("GitHub access token missing");
  const profile = await fetch("https://api.github.com/user", {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${accessToken}`,
      "user-agent": "Someone-Should-Fix-This"
    },
    signal: AbortSignal.timeout(8000)
  });
  if (!profile.ok) throw new Error(`GitHub profile request (${profile.status})`);
  const { id, login, name } = await profile.json();
  if (!Number.isSafeInteger(id) || id < 1 || typeof login !== "string" || !login) {
    throw new Error("GitHub identity rejected");
  }
  return { subject: String(id), name: (typeof name === "string" && name.trim()) || login };
}

module.exports = { STATE_COOKIE, STATE_PATH, configured, authorizeUrl, exchangeCode };
