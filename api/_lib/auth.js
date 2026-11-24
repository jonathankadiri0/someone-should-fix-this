"use strict";

const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { redis } = require("./store");

const scrypt = promisify(crypto.scrypt);
const COOKIE = "ssft_session";
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const USERNAME = /^[a-z0-9_]{3,20}$/;

function normalizeUsername(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validUsername(username) {
  return USERNAME.test(username);
}

function validPassword(password) {
  return typeof password === "string" && password.length >= 8 && password.length <= 200;
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

async function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored || "").split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await scrypt(password, Buffer.from(salt, "base64"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

function setSessionCookie(res, value, maxAge) {
  res.setHeader("Set-Cookie",
    `${COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);
}

async function startSession(res, username) {
  const sessionId = crypto.randomBytes(32).toString("base64url");
  await redis("SET", `session:${sessionId}`, username, "EX", SESSION_SECONDS);
  setSessionCookie(res, sessionId, SESSION_SECONDS);
}

async function endSession(req, res) {
  const sessionId = readCookie(req, COOKIE);
  if (sessionId) await redis("DEL", `session:${sessionId}`);
  setSessionCookie(res, "", 0);
}

async function currentUser(req) {
  const sessionId = readCookie(req, COOKIE);
  if (!sessionId || !/^[A-Za-z0-9_-]{20,100}$/.test(sessionId)) return null;
  const username = await redis("GET", `session:${sessionId}`);
  return username ? { username } : null;
}

module.exports = {
  normalizeUsername, validUsername, validPassword, hashPassword, verifyPassword,
  startSession, endSession, currentUser
};
