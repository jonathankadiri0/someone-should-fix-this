"use strict";

const crypto = require("node:crypto");
const seed = require("../../problems.json");
const store = require("./store");

const MIN_LENGTH = 10;
const MAX_LENGTH = 200;
const INDEX = "problems:index"; // dedupe key -> JSON {id, text, source}
const POOLS = { community: "problems:community", generated: "problems:generated" }; // id -> text
const ID_PATTERN = /^[0-9a-f]{16}$/;

function clean(text) {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
}

// Comparison form: case, punctuation, spacing and a leading "Placeholder:" are ignored.
function dedupeKey(text) {
  return clean(text).toLowerCase().replace(/^placeholder:\s*/, "")
    .replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
}

function problemId(text) {
  return crypto.createHash("sha256").update(dedupeKey(text)).digest("hex").slice(0, 16);
}

function toProblem(text, source) {
  const value = clean(text);
  return { id: problemId(value), text: value, source };
}

function normalize(text) {
  let value = clean(text);
  value = value.charAt(0).toUpperCase() + value.slice(1);
  return /[.!]$/.test(value) ? value : `${value}.`;
}

const seedProblems = seed.map((text) => toProblem(text, "seed")).filter((p) => p.text);
const seedByKey = new Map(seedProblems.map((p) => [dedupeKey(p.text), p]));
const seedById = new Map(seedProblems.map((p) => [p.id, p]));

// Deterministic checks from the v2 spec; returns a rejection code or null.
function precheck(text) {
  const value = clean(text);
  if (value.length < MIN_LENGTH) return "too_short";
  if (value.length > MAX_LENGTH) return "too_long";
  if (/[<>{}]/.test(value)) return "unsafe";
  if (/(https?:\/\/|www\.|\b[\w-]+\.(com|org|net|io|ie|co|uk|app|dev|ai|info|biz)\b)/i.test(value) ||
      /[\w.+-]+@[\w-]+\.[\w.]+/.test(value) ||
      /(^|\s)@\w+/.test(value) ||
      /\+?\d[\d\s().-]{7,}\d/.test(value)) return "has_link_or_contact";
  const letters = value.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 8 && letters.replace(/[^\p{Lu}]/gu, "").length / letters.length > 0.7) return "shouting";
  if (/\?$/.test(value)) return "question";
  if (/[.!?](?=\s+\S)/.test(value)) return "not_one_sentence";
  return null;
}

async function findExisting(text) {
  const key = dedupeKey(text);
  if (seedByKey.has(key)) return seedByKey.get(key);
  if (!store.configured()) return null;
  const row = await store.redis("HGET", INDEX, key);
  return row ? JSON.parse(row) : null;
}

async function findById(id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return null;
  if (seedById.has(id)) return seedById.get(id);
  if (!store.configured()) return null;
  const rows = await Promise.all(Object.entries(POOLS).map(async ([source, key]) => {
    const text = await store.redis("HGET", key, id);
    return text ? { id, text, source } : null;
  }));
  return rows.find(Boolean) || null;
}

async function save(problem, extra = {}) {
  const key = dedupeKey(problem.text);
  const added = await store.redis("HSETNX", INDEX, key, JSON.stringify({ ...problem, ...extra }));
  if (added !== 1) return false;
  try {
    await store.redis("HSET", POOLS[problem.source], problem.id, problem.text);
  } catch (error) {
    await store.redis("HDEL", INDEX, key).catch(() => {});
    throw error;
  }
  return true;
}

module.exports = {
  MIN_LENGTH, MAX_LENGTH, INDEX, POOLS, ID_PATTERN, clean, dedupeKey, problemId, toProblem, normalize,
  seedProblems, precheck, findExisting, findById, save
};
