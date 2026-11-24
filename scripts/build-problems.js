#!/usr/bin/env node
// Builds problems.json (a JSON array of strings) from content/problems.txt (one problem per line).
// Lines are trimmed; blank and duplicate lines are dropped; file order is kept.
// Usage: node scripts/build-problems.js

const fs = require('node:fs');
const path = require('node:path');
const { toProblem } = require('../api/_lib/problems');

const root = path.resolve(__dirname, '..');
const inputPath = path.join(root, 'content', 'problems.txt');
const outputPath = path.join(root, 'problems.json');

function parse(text) {
  const seen = new Set();
  const problems = [];
  const duplicates = [];

  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (seen.has(line)) {
      duplicates.push(line);
      continue;
    }
    seen.add(line);
    problems.push(line);
  }

  return { problems, duplicates };
}

function main() {
  if (!fs.existsSync(inputPath)) {
    console.error(`Missing ${path.relative(root, inputPath)}`);
    process.exit(1);
  }

  const { problems, duplicates } = parse(fs.readFileSync(inputPath, 'utf8'));

  for (const line of duplicates) console.warn(`Skipped duplicate: ${line}`);

  if (problems.length < 2) {
    console.error(`Need at least 2 problems for the shuffle, found ${problems.length}.`);
    process.exit(1);
  }

  fs.writeFileSync(outputPath, JSON.stringify(problems, null, 2) + '\n');
  fs.writeFileSync(path.join(root, 'seed-problems.json'), JSON.stringify(problems.map((text) => toProblem(text, 'seed')), null, 2) + '\n');
  console.log(`Wrote ${problems.length} problems to ${path.relative(root, outputPath)}`);
}

if (require.main === module) main();

module.exports = { parse };
