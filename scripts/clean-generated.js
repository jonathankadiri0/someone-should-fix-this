#!/usr/bin/env node
// Lists generated problems in Supabase that fail the current style rules
// (jargon, US spelling, "lacks a system" causes) and, with --apply, deletes them.
// Cards that already have reactions are never deleted, only listed, so no one's
// votes disappear. The generator tops the pool back up with new cards on its own.
//
// Usage:
//   vercel env pull .env.local
//   node --env-file=.env.local scripts/clean-generated.js           # preview only
//   node --env-file=.env.local scripts/clean-generated.js --apply   # delete
"use strict";

const data = require("../api/_lib/supabase-data");
const { generatedStyleIssue } = require("../api/_lib/problems");

const PAGE = 1000;

async function main(args) {
  const apply = args.length === 1 && args[0] === "--apply";
  if (args.length && !apply) throw new Error("Usage: node scripts/clean-generated.js [--apply]");
  if (!data.enabled || !data.configured()) {
    throw new Error("Set DATA_BACKEND=supabase, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (vercel env pull .env.local).");
  }

  const cards = [];
  for (let from = 0; ; from += PAGE) {
    const rows = await data.result(data.table("problems").select("id, text")
      .eq("source", "generated").order("id").range(from, from + PAGE - 1));
    cards.push(...rows);
    if (rows.length < PAGE) break;
  }

  const failing = cards.map((card) => ({ ...card, issue: generatedStyleIssue(card.text) })).filter((card) => card.issue);
  const withVotes = new Set();
  for (let i = 0; i < failing.length; i += 100) {
    const ids = failing.slice(i, i + 100).map(({ id }) => id);
    const rows = await data.result(data.table("problem_reactions")
      .select("problem_id, same_here_count, like_count, repost_count").in("problem_id", ids));
    for (const row of rows) {
      if (row.same_here_count + row.like_count + row.repost_count > 0) withVotes.add(row.problem_id);
    }
  }
  const removable = failing.filter(({ id }) => !withVotes.has(id));
  const kept = failing.filter(({ id }) => withVotes.has(id));

  console.log(`Checked ${cards.length} generated problems; ${failing.length} fail the style rules.\n`);
  for (const card of removable) console.log(`${apply ? "DELETE" : "would delete"}  [${card.issue}]  ${card.text}`);
  for (const card of kept) console.log(`keep (has votes)  [${card.issue}]  ${card.text}`);

  if (!apply) {
    console.log(`\nPreview only. Run again with --apply to delete ${removable.length} problem(s).`);
    return;
  }
  for (let i = 0; i < removable.length; i += 100) {
    const ids = removable.slice(i, i + 100).map(({ id }) => id);
    await data.result(data.table("problems").delete().eq("source", "generated").in("id", ids));
  }
  console.log(`\nDeleted ${removable.length} problem(s).`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { main };
