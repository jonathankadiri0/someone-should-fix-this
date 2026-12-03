"use strict";

const seedProblems = require("../../seed-problems.json");
// Seeds taken out of the shuffle. Their pages and share links keep working.
const retiredProblems = require("../../retired-problems.json");
const store = require("./store");
const data = require("./supabase-data");
const { ID_PATTERN, clean, dedupeKey, problemId } = require("./problem-identity");

const MIN_LENGTH = 10;
const MAX_LENGTH = 200;
const INDEX = "problems:index"; // dedupe key -> JSON {id, text, source}
const POOLS = { community: "problems:community", generated: "problems:generated" }; // id -> text
const knownSeeds = [...seedProblems, ...retiredProblems];
const seedByKey = new Map(knownSeeds.map((p) => [dedupeKey(p.text), p]));
const seedById = new Map(knownSeeds.map((p) => [p.id, p]));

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
const US_WORDS = new RegExp(`\\b(?:${[
  // -ize/-yze stems (UK -ise/-yse); "size", "prize" and "seize" are not stems here.
  "optimiz", "organiz", "reorganiz", "prioritiz", "standardiz", "centraliz", "customiz", "minimiz", "maximiz",
  "utiliz", "recogniz", "realiz", "analyz", "paralyz", "catalyz", "authoriz", "unauthoriz", "summariz", "digitiz",
  "categoriz", "specializ", "synchroniz", "apologiz", "emphasiz", "criticiz", "finaliz", "moderniz", "monetiz",
  "mobiliz", "normaliz", "personaliz", "sanitiz", "scrutiniz", "stabiliz", "steriliz", "subsidiz", "visualiz",
  "familiariz", "hospitaliz", "incentiviz", "itemiz", "memoriz", "jeopardiz", "legaliz", "localiz", "penaliz",
  "privatiz", "capitaliz", "characteriz", "computeriz", "fertiliz", "globaliz", "harmoniz", "immuniz",
  "industrializ", "initializ", "marginaliz", "materializ", "neutraliz", "patroniz", "polariz", "populariz",
  "rationaliz", "revitaliz", "vaporiz", "socializ", "synthesiz", "terroriz", "urbaniz", "victimiz", "winteriz", "energiz"
].map((stem) => `${stem}\\w*`).concat([
  // -or (UK -our)
  "color(?:s|ed|ful|ing|less|ation)?", "favor\\w*", "neighbor\\w*", "behavior\\w*", "labor(?:s|ed|ing|er|ers)?",
  "honor(?:s|ed|ing|able|ably)?", "flavor\\w*", "humor(?:s|ed)?", "rumor\\w*", "vapor(?:s)?", "harbor\\w*",
  "endeavor\\w*", "armor\\w*", "odor(?:s|less)?", "parlor\\w*", "tumor\\w*", "savior\\w*", "vigor",
  // -er (UK -re)
  "center(?:s|ed|ing)?", "theater\\w*", "liter(?:s)?", "fiber\\w*", "caliber", "somber", "specter", "luster",
  "meager", "maneuver\\w*",
  // single l (UK -ll-) and -ll (UK -l)
  "traveling", "traveled", "traveler\\w*", "canceled", "canceling", "labeled", "labeling", "modeled", "modeling",
  "fueled", "fueling", "signaled", "signaling", "totaled", "totaling", "leveled", "leveling", "counselor\\w*",
  "jeweler\\w*", "jewelry", "woolen", "fulfill", "fulfills", "fulfillment", "enroll", "enrolls", "enrollment\\w*",
  "installment\\w*", "skillful\\w*", "willful\\w*", "instill", "instills",
  // other spellings
  "catalog", "catalogs", "cataloged", "cataloging", "defense", "offense", "pretense", "gray", "aluminum",
  // "tire" only as the noun, so the verb ("staff tire") passes
  "(?:a|the|their|its|our|your|car|van|lorry|truck|bike|bicycle|spare|flat|replacement|winter|summer|new|worn|used|front|rear)\\s+tires?",
  "tires?\\s+(?:burst|bursts|blow|blows|blowouts?|size|sizes|pressure|pressures|shop|shops|fitter|fitters|fitting|repair|repairs|tread|wear|change|changes|stock|supplier|suppliers|dealer|dealers)",
  "sulfur\\w*", "pajamas?", "mold(?:s|y|ed|ing)?", "plow\\w*", "cozy", "mustache", "smolder\\w*", "skeptic\\w*",
  "pediatric\\w*", "anesthe\\w*", "esthetic\\w*", "hemorrh\\w*", "diarrhea", "fetus\\w*", "estrogen",
  "paycheck\\w*", "airplane\\w*", "check(?:book|books)", "draft beer"
]).join("|")})\\b`, "i");

// Consultant-speak that makes a card read like a slide, not something a business owner would say.
const JARGON = /\b(optimal|optimi[sz](e|es|ed|ing|ation)|leverag(e|es|ed|ing)|streamlin(e|es|ed|ing)|stakeholders?|synerg(y|ies)|scalab(le|ility)|holistic|end-to-end|actionable|data-driven|demand patterns|product mix|operational efficienc(y|ies)|inefficienc(y|ies)|resource allocation|workflows?|utili[sz](e|es|ed|ing|ation))\b/i;

// The prompt asks for 10-18 words; anything past this reads as a paragraph on the card.
const GENERATED_MAX_WORDS = 20;

function generatedStyleIssue(text) {
  if (wordCount(text) > GENERATED_MAX_WORDS) return "too_long";
  if (MISSING_PRODUCT.test(text)) return "missing_product";
  if (US_WORDS.test(text)) return "us_spelling";
  if (JARGON.test(text)) return "jargon";
  return null;
}

function wordCount(text) {
  return clean(text).split(" ").filter(Boolean).length;
}

// The model's shorter wording is only used when it is a clean, genuinely shorter
// sentence that still reads as a full problem; otherwise the reader's words stand.
function acceptShortened(original, shortened) {
  if (typeof shortened !== "string") return null;
  const text = normalize(clean(shortened));
  const words = wordCount(text);
  if (precheck(text) || words < 8 || words >= wordCount(original) || text.length >= clean(original).length) return null;
  if (dedupeKey(text) === dedupeKey(original)) return null;
  return text;
}

async function findExisting(text) {
  const key = dedupeKey(text);
  const seed = seedByKey.get(key) || seedById.get(problemId(text));
  if (seed) return seed;
  if (!store.configured()) return null;
  if (data.enabled) return data.findProblem(key);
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
  if (data.enabled) return cards.map(publicProblem);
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
    if (data.enabled) {
      for (const card of await data.findProblems(missing)) found.set(card.id, card);
    } else {
      const pools = await Promise.all(Object.entries(POOLS).map(async ([source, key]) =>
        [source, await store.redis("HMGET", key, ...missing)]));
      for (const [source, texts] of pools) {
        for (const [index, text] of texts.entries()) {
          const id = missing[index];
          if (text && !found.has(id)) found.set(id, { id, text, source });
        }
      }
    }
  }
  const cards = await withAttribution([...found.values()]);
  const byId = new Map(cards.map((card) => [card.id, card]));
  return ids.map((id) => seedById.get(id) || byId.get(id) || null);
}

// Every public card ID, seeds first, for the sitemap. Stored cards are capped so the response stays small.
async function listIds(limit = 5000) {
  const ids = seedProblems.map(({ id }) => id);
  if (!store.configured()) return ids;
  try {
    if (data.enabled) {
      const rows = await data.result(data.table("problems").select("id").limit(limit));
      ids.push(...rows.map(({ id }) => id));
    } else {
      for (const key of [POOLS.community, POOLS.generated]) ids.push(...await store.redis("HKEYS", key));
    }
  } catch { /* Fall back to seeds if storage is unavailable. */ }
  return [...new Set(ids)].filter((id) => ID_PATTERN.test(id)).slice(0, limit);
}

async function save(problem, extra = {}) {
  const key = dedupeKey(problem.text);
  if (data.enabled) return data.saveProblem(key, { ...problem, ...extra });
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
  seedProblems, precheck, generatedStyleIssue, wordCount, acceptShortened, findExisting, findById, findByIds, listIds, publicProblem, withAttribution, save
};
