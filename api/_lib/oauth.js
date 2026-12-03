"use strict";

const crypto = require("node:crypto");

function origin(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"] || (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
  return `${String(proto).split(",")[0]}://${host}`;
}

// Only same-site paths, including after the URL parser normalizes dot segments and slashes.
function safeReturn(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 2000 || /[\u0000-\u001f\\]/.test(value)) return "/";
  try {
    const url = new URL(value, "https://same.invalid");
    const path = url.pathname + url.search + url.hash;
    return url.origin === "https://same.invalid" && !path.startsWith("//") && path.length <= 200 ? path : "/";
  } catch {
    return "/";
  }
}

function withAuthError(path, code) {
  const url = new URL(safeReturn(path), "https://same.invalid");
  url.searchParams.set("auth_error", code);
  return url.pathname + url.search + url.hash;
}

function b64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

function sameState(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function redirect(res, location) {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", "no-store");
  res.end();
}

module.exports = { origin, safeReturn, withAuthError, b64url, sameState, redirect };
