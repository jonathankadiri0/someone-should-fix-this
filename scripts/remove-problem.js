#!/usr/bin/env node
// Removes a community or generated problem from the live pool.
// Usage: vercel env pull .env.local && node --env-file=.env.local scripts/remove-problem.js "<problem text or id>"
"use strict";

const store = require("../api/_lib/store");
const { ID_PATTERN, INDEX, POOLS, dedupeKey, seedProblems } = require("../api/_lib/problems");

async function main() {
  const query = process.argv.slice(2).join(" ").trim();
  if (!query) throw new Error('Usage: node scripts/remove-problem.js "<problem text or id>"');
  let key = dedupeKey(query);
  const isId = ID_PATTERN.test(query);
  if (seedProblems.some(({ id, text }) => isId ? id === query : dedupeKey(text) === key)) {
    console.log("This is a seed problem. Remove its row from content/problems.txt and rebuild the seed catalogs.");
    process.exitCode = 1;
    return;
  }
  if (!store.configured()) throw new Error("Set KV_REST_API_URL and KV_REST_API_TOKEN (vercel env pull .env.local).");

  if (isId) {
    const rows = (await store.redis("HGETALL", INDEX)) || [];
    for (let i = 0; i < rows.length; i += 2) {
      if (JSON.parse(rows[i + 1]).id === query) key = rows[i];
    }
  }
  const row = await store.redis("HGET", INDEX, key);
  if (!row) {
    console.log("Not found in the live pool.");
    process.exitCode = 1;
    return;
  }
  const problem = JSON.parse(row);
  await store.redis("HDEL", POOLS[problem.source], problem.id);
  await store.redis("HDEL", INDEX, key);
  console.log(`Removed (${problem.source}): ${problem.text}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
