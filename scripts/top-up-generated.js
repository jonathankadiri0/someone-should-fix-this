#!/usr/bin/env node
// One-off top-up of the generated pool to a target size, using the same checks as live generation.
// Usage: vercel env pull .env.local && node --env-file=.env.local scripts/top-up-generated.js <target> [--apply]
"use strict";

const store = require("../api/_lib/store");
const data = require("../api/_lib/supabase-data");
const ai = require("../api/_lib/ai");
const problems = require("../api/_lib/problems");

const BATCH = 20;
const MAX_ROUNDS = 10;

async function main(args) {
  const target = Number(args[0]);
  const apply = args[1] === "--apply";
  if (!Number.isSafeInteger(target) || target < 1 || args.length > 2 || (args[1] && !apply)) {
    throw new Error("Usage: node scripts/top-up-generated.js <target> [--apply]");
  }
  if (data.enabled) throw new Error("This script only supports a Redis-backed problem pool.");
  if (!store.configured() || !ai.configured()) throw new Error("Set KV_REST_API_URL, KV_REST_API_TOKEN and ANTHROPIC_API_KEY.");
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const size = Number(await store.redis("HLEN", problems.POOLS.generated));
    const wanted = Math.min(BATCH, target - size);
    if (wanted < 1) return console.log(`Pool has ${size} generated problems.`);
    const flat = (await store.redis("HRANDFIELD", problems.POOLS.generated, 15, "WITHVALUES")) || [];
    const avoid = flat.filter((_, i) => i % 2 === 1);
    const keys = new Set();
    const candidates = [];
    for (const raw of (await ai.generateProblems(wanted, avoid)).slice(0, wanted)) {
      const text = problems.normalize(raw);
      const key = problems.dedupeKey(text);
      if (problems.precheck(text) || problems.generatedStyleIssue(text) || keys.has(key)) continue;
      keys.add(key);
      if (!(await problems.findExisting(text))) candidates.push(text);
    }
    if (!candidates.length) continue;
    const verdicts = await ai.checkProblems(candidates, 30000);
    for (let i = 0; i < candidates.length; i += 1) {
      if (!verdicts[i].valid) continue;
      if (!apply) console.log(`would add: ${candidates[i]}`);
      else if (await problems.save(problems.toProblem(candidates[i], "generated"))) console.log(`added: ${candidates[i]}`);
    }
    if (!apply) return console.log("Dry run only. Pass --apply to save them.");
  }
  console.log(`Stopped after ${MAX_ROUNDS} rounds at ${await store.redis("HLEN", problems.POOLS.generated)} generated problems.`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
