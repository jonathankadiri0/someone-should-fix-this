#!/usr/bin/env node
// Re-checks every live generated problem: removes deterministic rule failures, lists AI-flagged ones for review.
// Usage: vercel env pull .env.local && node --env-file=.env.local scripts/recheck-generated.js [--apply]
"use strict";

const store = require("../api/_lib/store");
const ai = require("../api/_lib/ai");
const { POOLS, generatedStyleIssue } = require("../api/_lib/problems");
const { removeCards } = require("./remove-flagged-problems");

const BATCH = 20;

async function main(args) {
  const apply = args.length === 1 && args[0] === "--apply";
  if (args.length && !apply) throw new Error("Usage: node scripts/recheck-generated.js [--apply]");
  if (!store.configured() || !ai.configured()) throw new Error("Set KV_REST_API_URL, KV_REST_API_TOKEN and ANTHROPIC_API_KEY.");
  const flat = (await store.redis("HGETALL", POOLS.generated)) || [];
  const cards = [];
  for (let i = 0; i < flat.length; i += 2) cards.push([flat[i], flat[i + 1]]);
  const failing = [];
  const toCheck = [];
  for (const card of cards) {
    const issue = generatedStyleIssue(card[1]);
    if (issue) failing.push([...card, issue]);
    else toCheck.push(card);
  }
  // Only deterministic failures are removed: batch AI verdicts are noisy and a missing verdict reads as "unclear".
  const flagged = [];
  for (let i = 0; i < toCheck.length; i += BATCH) {
    const batch = toCheck.slice(i, i + BATCH);
    const verdicts = await ai.checkProblems(batch.map(([, text]) => text), 30000);
    batch.forEach((card, j) => { if (!verdicts[j].valid) flagged.push([...card, verdicts[j].reason]); });
  }
  console.log(`${cards.length} generated problems, ${failing.length} fail the deterministic rules (removed with --apply):`);
  for (const [id, text, reason] of failing) console.log(`${reason} ${id} ${text}`);
  console.log(`${flagged.length} more flagged by the AI check for manual review (never removed here):`);
  for (const [id, text, reason] of flagged) console.log(`${reason} ${id} ${text}`);
  if (failing.length) await removeCards(failing.map(([id, text]) => [id, text]), apply);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
