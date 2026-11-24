"use strict";

const crypto = require("node:crypto");
const { redis } = require("./store");

const COOKIE = "ssft_session";
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const PROFILE_TEXT = ["name", "country", "role"];

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

function addCookie(res, name, value, maxAge, path = "/") {
  const existing = res.getHeader("Set-Cookie");
  const cookies = Array.isArray(existing) ? existing : existing ? [existing] : [];
  res.setHeader("Set-Cookie", [...cookies,
    `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`]);
}

async function startSession(res, userId) {
  const sessionId = crypto.randomBytes(32).toString("base64url");
  await redis("SET", `session:${sessionId}`, userId, "EX", SESSION_SECONDS);
  addCookie(res, COOKIE, sessionId, SESSION_SECONDS);
}

async function endSession(req, res) {
  const sessionId = readCookie(req, COOKIE);
  if (sessionId) await redis("DEL", `session:${sessionId}`);
  addCookie(res, COOKIE, "", 0);
}

// Creates the account on first sign-in; keeps an existing account's profile untouched.
async function upsertUser({ provider, subject, name }) {
  const id = `${provider[0]}_${subject}`;
  const created = await redis("HSETNX", `user:${id}`, "provider", provider);
  if (created === 1) {
    await redis("HSET", `user:${id}`, "providerName", name || "", "createdAt", new Date().toISOString());
  }
  return id;
}

async function currentUser(req) {
  const sessionId = readCookie(req, COOKIE);
  if (!sessionId || !/^[A-Za-z0-9_-]{20,100}$/.test(sessionId)) return null;
  const id = await redis("GET", `session:${sessionId}`);
  if (!id) return null;
  const fields = await redis("HGETALL", `user:${id}`);
  if (!fields || !fields.length) return null;
  const record = {};
  for (let i = 0; i < fields.length; i += 2) record[fields[i]] = fields[i + 1];
  const profile = readProfile(record.profile);
  return {
    id,
    provider: record.provider,
    name: profile.name || record.providerName || null,
    profile,
    profileComplete: record.profileSeen === "1"
  };
}

function readProfile(json) {
  let stored = {};
  try { stored = JSON.parse(json || "{}") || {}; } catch {}
  return {
    name: stored.name ?? null,
    country: stored.country ?? null,
    role: stored.role ?? null,
    industries: stored.industries ?? null
  };
}

// Every field is optional; returns null for anything outside the contract.
function parseProfile(body) {
  const allowed = [...PROFILE_TEXT, "industries"];
  if (Object.keys(body).some((key) => !allowed.includes(key))) return null;
  const profile = {};
  for (const key of PROFILE_TEXT) {
    const value = body[key];
    if (value === undefined || value === null) { profile[key] = null; continue; }
    if (typeof value !== "string") return null;
    const text = value.replace(/\s+/g, " ").trim();
    if (text.length > 100) return null;
    profile[key] = text || null;
  }
  const industries = body.industries;
  if (industries === undefined || industries === null) profile.industries = null;
  else {
    if (!Array.isArray(industries) || industries.length > 10) return null;
    const list = [];
    for (const item of industries) {
      if (typeof item !== "string") return null;
      const text = item.replace(/\s+/g, " ").trim();
      if (text.length > 40) return null;
      if (text && !list.includes(text)) list.push(text);
    }
    profile.industries = list.length ? list : null;
  }
  return profile;
}

async function saveProfile(userId, profile) {
  await redis("HSET", `user:${userId}`, "profile", JSON.stringify(profile), "profileSeen", "1");
}

function publicUser(user) {
  if (!user) return null;
  const id = crypto.createHash("sha256").update(`user:${user.id}`).digest("hex").slice(0, 16);
  return { id, name: user.name, provider: user.provider, profileComplete: user.profileComplete };
}

module.exports = {
  readCookie, addCookie, startSession, endSession, upsertUser, currentUser,
  parseProfile, saveProfile, publicUser
};
