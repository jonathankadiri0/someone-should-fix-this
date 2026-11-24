#!/usr/bin/env node
"use strict";

const { createHash } = require("node:crypto");
const { redis } = require("../api/_lib/store");
const { problemRow, submissionRow, rpc } = require("../api/_lib/supabase-data");
const { dedupeKey } = require("../api/_lib/problem-identity");

async function scan(command, keyOrPattern) {
  const results = new Map();
  let cursor = "0";
  do {
    const args = command === "SCAN" ? [cursor, "MATCH", keyOrPattern] : [keyOrPattern, cursor];
    const [next, page] = await redis(command, ...args, "COUNT", 100);
    cursor = String(next);
    const paired = command === "HSCAN" || command === "ZSCAN";
    for (let i = 0; i < page.length; i += paired ? 2 : 1) results.set(page[i], paired ? page[i + 1] : true);
  } while (cursor !== "0");
  return results;
}

async function loadProblems() {
  const keys = ["problems:index", "problems:community", "problems:generated"];
  const [index, community, generated] = await Promise.all(keys.map((key) => scan("HSCAN", key)));
  const problems = [];
  for (const [source, pool] of Object.entries({ community, generated })) {
    for (const [id, text] of pool) {
      const key = dedupeKey(text);
      const row = index.has(key) ? JSON.parse(index.get(key)) : { id, text, source };
      if (row.id !== id || row.text !== text || row.source !== source) throw new Error("Problem pool and index disagree");
      index.delete(key);
      problems.push(problemRow(key, row));
    }
  }
  if (index.size) throw new Error("The dedupe index contains cards missing from their pools");
  return problems;
}

async function loadUsers() {
  const records = [];
  for (const key of (await scan("SCAN", "user:*")).keys()) {
    const hash = await scan("HSCAN", key);
    if (!hash.size) continue;
    const profile = JSON.parse(hash.get("profile") || "{}") || {};
    records.push({
      id: key.slice(5), provider: hash.get("provider"), provider_name: hash.get("providerName") ?? null,
      provider_first_name: hash.get("providerGivenName") ?? null, created_at: hash.get("createdAt") ?? null,
      profile_name: profile.name ?? null, country: profile.country ?? null, gender: profile.gender ?? null,
      role: profile.role ?? null, industries: profile.industries ?? null, profile_seen: hash.get("profileSeen") === "1",
      show_first_name: hash.get("showFirstName") === "1", anonymous_spotter: hash.get("anonymousSpotter") === "1"
    });
  }
  return records;
}

async function loadSubmissions() {
  const submissions = [];
  for (const key of (await scan("SCAN", "submission:*")).keys()) {
    const record = await redis("GET", key);
    if (record) submissions.push(submissionRow(JSON.parse(record)));
  }
  return submissions;
}

async function loadVotes() {
  const votes = new Map();
  for (const prefix of ["reactions:voters:", "engagement:voters:"]) {
    for (const key of (await scan("SCAN", prefix + "*")).keys()) {
      const problem_id = key.slice(prefix.length);
      for (const marker of (await scan("SSCAN", key)).keys()) {
        const [kind, browser_id] = marker.split(":");
        const reaction = kind === "wouldPay" ? "like" : kind;
        if (!browser_id || !["haveThisToo", "like", "repost"].includes(reaction)) throw new Error("Unknown voter marker");
        votes.set(`${problem_id}:${reaction}:${browser_id}`, { problem_id, reaction, browser_id });
      }
    }
  }
  return [...votes.values()];
}

async function loadTotals() {
  const hashes = ["engagement:reactions:haveThisToo", "engagement:reactions:like", "engagement:reactions:repost",
    "reactions:haveThisToo", "reactions:wouldPay", "engagement:legacy:like"];
  const [same, likes, reposts, legacySame, legacyPay, migrated, legacyRank, weighted] = await Promise.all([
    ...hashes.map((key) => scan("HSCAN", key)), scan("ZSCAN", "reactions:rank"), scan("ZSCAN", "engagement:score:all")
  ]);
  const ids = new Set([same, likes, reposts, legacySame, legacyPay, migrated, legacyRank, weighted]
    .flatMap((map) => [...map.keys()]));
  const number = (map, id) => Number(map.get(id) || 0);
  return [...ids].map((problem_id) => ({
    problem_id, same_here_count: number(same, problem_id), like_count: number(likes, problem_id),
    repost_count: number(reposts, problem_id), legacy_same_here_count: number(legacySame, problem_id),
    legacy_like_count: number(legacyPay, problem_id) + number(migrated, problem_id),
    legacy_ranked: legacyRank.has(problem_id), weighted_score: number(weighted, problem_id)
  }));
}

async function loadDaily(prefix, idColumn, scoreColumn) {
  const rows = [];
  for (const key of (await scan("SCAN", prefix + "*")).keys()) {
    const suffix = key.slice(prefix.length);
    if (!/^\d+$/.test(suffix)) continue;
    for (const [id, score] of await scan("ZSCAN", key)) {
      rows.push({ utc_day: Number(suffix), [idColumn]: id, [scoreColumn]: Number(score) });
    }
  }
  return rows;
}

function sortRows(rows) {
  return rows.sort((a, b) => {
    const x = JSON.stringify(a);
    const y = JSON.stringify(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

async function readSnapshot() {
  const [problems, users, submissions, reaction_votes, problem_reactions, problem_daily_scores, spotters,
    spotter_daily_scores] = await Promise.all([
    loadProblems(), loadUsers(), loadSubmissions(), loadVotes(), loadTotals(),
    loadDaily("engagement:score:day:", "problem_id", "score"), scan("ZSCAN", "engagement:spotters:all"),
    loadDaily("engagement:spotters:", "user_id", "points")
  ]);
  const spotter_scores = [...spotters].map(([user_id, points]) => ({ user_id, points: Number(points) }));
  return { problems: sortRows(problems), users: sortRows(users), submissions: sortRows(submissions),
    reaction_votes: sortRows(reaction_votes), problem_reactions: sortRows(problem_reactions),
    problem_daily_scores: sortRows(problem_daily_scores), spotter_scores: sortRows(spotter_scores),
    spotter_daily_scores: sortRows(spotter_daily_scores) };
}

function sanitizeSnapshot(snapshot) {
  const clean = (text) => text.replace(/[\u0000\uD800-\uDFFF]/gu, (char) => char === "\u0000" ? "" : "\uFFFD");
  let changedValues = 0;
  let changedKeys = 0;
  function visit(value) {
    if (typeof value === "string") {
      const cleaned = clean(value);
      if (cleaned !== value) changedValues++;
      return cleaned;
    }
    if (Array.isArray(value)) return value.map(visit);
    if (value === null || typeof value !== "object") return value;
    const entries = new Map();
    for (const [key, child] of Object.entries(value)) {
      const cleaned = clean(key);
      if (entries.has(cleaned)) throw new Error("Sanitization produced a duplicate object key");
      if (cleaned !== key) changedKeys++;
      entries.set(cleaned, visit(child));
    }
    return Object.fromEntries(entries);
  }
  return { snapshot: visit(snapshot), changedValues, changedKeys };
}

async function main(args) {
  const apply = args[0] === "--apply" && args[1] === "--target" && args.length === 3;
  if (args.length && !apply) throw new Error("Usage: node scripts/migrate-redis-to-supabase.js [--apply --target <Supabase origin>]");
  if (apply && (!process.env.SUPABASE_URL || new URL(process.env.SUPABASE_URL).origin !== args[2] ||
    !process.env.SUPABASE_SERVICE_ROLE_KEY)) throw new Error("Explicit target must match SUPABASE_URL and have a service-role key");
  const { snapshot, changedValues, changedKeys } = sanitizeSnapshot(await readSnapshot());
  const digest = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
  console.log("Snapshot rows:", JSON.stringify(Object.fromEntries(Object.entries(snapshot).map(([name, rows]) => [name, rows.length]))));
  console.log("Sanitized string values:", changedValues);
  if (changedKeys) console.log("Sanitized object keys:", changedKeys);
  console.log("Snapshot digest:", digest);
  if (!apply) return console.log("Dry run only. Supabase was not contacted.");
  const copied = await rpc("import_redis_snapshot", { snapshot, digest });
  console.log(copied ? "Snapshot imported." : "This snapshot was already imported; no rows changed.");
}

if (require.main === module) main(process.argv.slice(2)).catch(() => {
  console.error("Migration stopped; no retry was attempted. Check source consistency, explicit target, and empty target schema.");
  process.exitCode = 1;
});

module.exports = { readSnapshot };
