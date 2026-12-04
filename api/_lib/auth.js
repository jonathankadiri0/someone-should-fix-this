"use strict";

const crypto = require("node:crypto");
const { redis } = require("./store");
const data = require("./supabase-data");

const COOKIE = "ssft_session";
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const PROVIDER_PREFIX = new Map([["google", "g"], ["email", "e"], ["github", "h"], ["test", "t"]]);
const PROFILE_TEXT = ["name", "role"];
const REQUIRED = ["name"];
const GENDERS = ["female", "male", "non_binary", "prefer_not_to_say"];
// ISO 3166-1 alpha-2.
const COUNTRIES = new Set(`
  AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ
  BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR
  CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
  GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU
  ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ
  LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ
  MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF
  PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI
  SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR
  TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
`.trim().split(/\s+/));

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
  addCookie(res, COOKIE, "", 0);
  const sessionId = readCookie(req, COOKIE);
  if (sessionId) await redis("DEL", `session:${sessionId}`);
}

// Creates the account on first sign-in; keeps an existing account's profile untouched.
async function upsertUser({ provider, subject, name, givenName }) {
  const prefix = PROVIDER_PREFIX.get(provider);
  if (!prefix) throw new Error("Unknown auth provider");
  const id = `${prefix}_${subject}`;
  if (data.enabled) {
    await data.upsertUser(id, { provider, name, givenName });
    return id;
  }
  if (provider === "email" && name) {
    await redis("EVAL", `
      if redis.call("HSETNX", KEYS[1], "provider", "email") == 1 then
        redis.call("HSET", KEYS[1], "createdAt", ARGV[2])
      end
      local name = redis.call("HGET", KEYS[1], "providerName")
      if not name or name == "" then redis.call("HSET", KEYS[1], "providerName", ARGV[1]) end
    `, 1, `user:${id}`, name, new Date().toISOString());
    return id;
  }
  const created = await redis("HSETNX", `user:${id}`, "provider", provider);
  if (created === 1) {
    await redis("HSET", `user:${id}`, "providerName", name || "", "createdAt", new Date().toISOString());
  }
  if (provider === "google") {
    await redis("HSET", `user:${id}`, "providerGivenName", givenName || "");
  }
  return id;
}

async function emailSignInName(subject) {
  const id = `${PROVIDER_PREFIX.get("email")}_${subject}`;
  const record = await (data.enabled ? data.readUser(id) : readRedisUser(id));
  return record?.providerName?.trim() || readProfile(record?.profile).name;
}

async function currentUser(req) {
  const sessionId = readCookie(req, COOKIE);
  if (!sessionId || !/^[A-Za-z0-9_-]{20,100}$/.test(sessionId)) return null;
  const id = await redis("GET", `session:${sessionId}`);
  if (!id) return null;
  const record = data.enabled ? await data.readUser(id) : await readRedisUser(id);
  if (!record) return null;
  const profile = readProfile(record.profile);
  return {
    id,
    provider: record.provider,
    name: profile.name || record.providerName || null,
    profile,
    attributionName: attributionName(record.providerGivenName),
    preferences: {
      showFirstName: record.showFirstName === "1",
      anonymousSpotter: record.anonymousSpotter === "1"
    },
    profileComplete: Boolean(profile.name)
  };
}

async function readRedisUser(id) {
  const fields = await redis("HGETALL", `user:${id}`);
  if (!fields || !fields.length) return null;
  const record = {};
  for (let i = 0; i < fields.length; i += 2) record[fields[i]] = fields[i + 1];
  return record;
}

function readProfile(json) {
  let stored = {};
  try { stored = JSON.parse(json || "{}") || {}; } catch {}
  return {
    name: stored.name ?? null,
    country: COUNTRIES.has(stored.country) ? stored.country : null,
    gender: stored.gender ?? null,
    role: stored.role ?? null,
    industries: stored.industries ?? null
  };
}

// Returns null for anything outside the contract.
function parseProfile(body) {
  const allowed = [...PROFILE_TEXT, "country", "gender", "industries"];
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
  const country = typeof body.country === "string" ? body.country.trim().toUpperCase() : body.country;
  if (country === undefined || country === null || country === "") profile.country = null;
  else if (COUNTRIES.has(country)) profile.country = country;
  else return null;
  const gender = body.gender;
  if (gender === undefined || gender === null || gender === "") profile.gender = null;
  else if (GENDERS.includes(gender)) profile.gender = gender;
  else return null;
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

function missingFields(profile) {
  return REQUIRED.filter((key) => !profile[key]);
}

async function saveProfile(userId, profile) {
  if (data.enabled) return data.saveProfile(userId, profile);
  await redis("HSET", `user:${userId}`, "profile", JSON.stringify(profile), "profileSeen", "1");
}

function publicUser(user) {
  if (!user) return null;
  const id = crypto.createHash("sha256").update(`user:${user.id}`).digest("hex").slice(0, 16);
  return { id, name: user.name, provider: user.provider, profileComplete: user.profileComplete,
    canShowFirstName: Boolean(user.attributionName) };
}

function attributionName(givenName) {
  if (typeof givenName !== "string" || !/^\p{L}[\p{L}\p{M}'’-]{0,99}$/u.test(givenName) ||
      /^\p{Script=Latin}\p{M}*$/u.test(givenName)) return null;
  return givenName;
}

async function spotterIdentity(id) {
  const [givenName, anonymous] = await (data.enabled ? data.spotterFields(id) :
    redis("HMGET", `user:${id}`, "providerGivenName", "anonymousSpotter"));
  return anonymous === "1" ? { anonymous: true } : { firstName: attributionName(givenName) || "Spotter" };
}

async function savePreference(id, key, value) {
  if (data.enabled) return data.savePreference(id, key, value);
  await redis("HSET", `user:${id}`, key, value ? "1" : "0");
}

module.exports = {
  readCookie, addCookie, startSession, endSession, upsertUser, currentUser, emailSignInName,
  parseProfile, missingFields, saveProfile, publicUser, spotterIdentity, savePreference
};
