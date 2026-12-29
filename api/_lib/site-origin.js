"use strict";

const CANONICAL_ORIGIN = "https://www.someoneshouldfix.com";

// Links in emails only ever point at our own hosts, whatever Host header the request carried.
function siteOrigin(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  if (!host) return CANONICAL_ORIGIN;
  if (["www.someoneshouldfix.com", "someoneshouldfix.com", "ssft-preview.vercel.app"].includes(host)) {
    return `https://${host}`;
  }
  if (!process.env.VERCEL && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host)) {
    const proto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
    return `${proto}://${host}`;
  }
  return CANONICAL_ORIGIN;
}

module.exports = { siteOrigin };
