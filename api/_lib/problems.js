"use strict";

const seedProblems = require("../../seed-problems.json");
const store = require("./store");
const { ID_PATTERN, clean, dedupeKey, problemId } = require("./problem-identity");

const MIN_LENGTH = 10;
const MAX_LENGTH = 200;
const INDEX = "problems:index"; // dedupe key -> JSON {id, text, source}
const POOLS = { community: "problems:community", generated: "problems:generated" }; // id -> text
const seedByKey = new Map(seedProblems.map((p) => [dedupeKey(p.text), p]));
const seedById = new Map(seedProblems.map((p) => [p.id, p]));

function toProblem(text, source) {
  const value = clean(text);
  const seedId = source === "seed" ? seedByKey.get(dedupeKey(value))?.id : undefined;
  return { id: seedId || problemId(value), text: value, source };
}

function normalize(text) {
  let value = clean(text);
  value = value.charAt(0).toUpperCase() + value.slice(1);
  return /[.!]$/.test(value) ? value : `${value}.`;
}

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

// Generated text only: missing-product causes and US spellings that the prompt asks the model to avoid.
const MISSING_PRODUCT = /\b(lacks?|lacking|without|no|have no|has no)\s+(an?\s+)?(easy\s+|simple\s+|shared\s+|central(ised|ized)?\s+|integrated\s+|automated\s+|efficient\s+|transparent\s+|real-time\s+|reliable\s+)*(system|platform|tool|software|app|way to (remind|track|alert|notify)|reminder|reminders|optimi[sz]ation|visibility into)s?\b/i;
const US_WORDS = /\b(?:optimiz\w*|organiz\w*|prioritiz\w*|standardiz\w*|centraliz\w*|customiz\w*|minimiz\w*|maximiz\w*|utiliz\w*|recogniz\w*|realiz\w*|analyz\w*|authoriz\w*|unauthoriz\w*|summariz\w*|digitiz\w*|categoriz\w*|specializ\w*|synchroniz\w*|color(?:s|ed|ful|ing|less|ation)?|favor\w*|neighbor\w*|behavior\w*|labor|honor(?:s|ed|ing|able|ably)?|center|centers|centered|catalog|catalogs|traveling|traveled|traveler\w*|canceled|canceling|defense|fulfill|fulfills|gray)\b/i;

function generatedStyleIssue(text) {
  if (MISSING_PRODUCT.test(text)) return "missing_product";
  if (US_WORDS.test(text)) return "us_spelling";
  return null;
}

async function findExisting(text) {
  const key = dedupeKey(text);
  const seed = seedByKey.get(key) || seedById.get(problemId(text));
  if (seed) return seed;
  if (!store.configured()) return null;
  const row = await store.redis("HGET", INDEX, key);
  return row ? JSON.parse(row) : null;
}

async function findById(id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return null;
  return (await findByIds([id]))[0];
}

function publicProblem({ id, text, source, spottedBy }) {
  return { id, text, source, ...(spottedBy ? { spottedBy } : {}) };
}

async function withAttribution(cards) {
  const community = cards.filter(({ source }) => source === "community");
  if (!community.length) return cards;
  const rows = await store.redis("HMGET", INDEX, ...community.map(({ text }) => dedupeKey(text)));
  const names = new Map();
  for (const [i, row] of rows.entries()) {
    if (!row) continue;
    const { id, source, spottedBy } = JSON.parse(row);
    if (id === community[i].id && source === "community" && spottedBy) names.set(id, spottedBy);
  }
  return cards.map((card) => card.source === "community" && names.has(card.id)
    ? { ...card, spottedBy: names.get(card.id) } : card);
}

async function findByIds(ids) {
  const missing = ids.filter((id) => !seedById.has(id) && ID_PATTERN.test(id));
  const found = new Map();
  if (store.configured() && missing.length) {
    const pools = await Promise.all(Object.entries(POOLS).map(async ([source, key]) =>
      [source, await store.redis("HMGET", key, ...missing)]));
    for (const [source, texts] of pools) {
      for (const [index, text] of texts.entries()) {
        const id = missing[index];
        if (text && !found.has(id)) found.set(id, { id, text, source });
      }
    }
  }
  const cards = await withAttribution([...found.values()]);
  const byId = new Map(cards.map((card) => [card.id, card]));
  return ids.map((id) => seedById.get(id) || byId.get(id) || null);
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
  seedProblems, precheck, generatedStyleIssue, findExisting, findById, findByIds, publicProblem, withAttribution, save
};
