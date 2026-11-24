"use strict";

function send(res, status, body, cacheControl = "no-store") {
  res.statusCode = status;
  res.setHeader("Cache-Control", cacheControl);
  if (body === undefined) return res.end();
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function fail(res, status, error) {
  send(res, status, { error });
}

function allowMethods(req, res, methods) {
  if (methods.includes(req.method)) return true;
  res.setHeader("Allow", methods.join(", "));
  fail(res, 405, "method_not_allowed");
  return false;
}

// Cookie-authenticated mutations must come from this site as JSON (CSRF guard).
function checkMutation(req, res) {
  const origin = req.headers.origin;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  let sameOrigin = false;
  try {
    sameOrigin = Boolean(origin && host && new URL(origin).host === host);
  } catch {}
  const isJson = /^application\/json\b/i.test(req.headers["content-type"] || "");
  if (!sameOrigin || !isJson) {
    fail(res, 403, "bad_origin");
    return false;
  }
  return true;
}

async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

async function readJsonOrFail(req, res) {
  try {
    const body = await readJson(req);
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {}
  fail(res, 400, "invalid_json");
  return null;
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  return (forwarded ? String(forwarded).split(",")[0] : req.socket?.remoteAddress || "unknown").trim();
}

function handler(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (error) {
      console.error(error);
      if (!res.headersSent) fail(res, 500, "server_error");
    }
  };
}

module.exports = { send, fail, allowMethods, checkMutation, readJsonOrFail, clientIp, handler };
