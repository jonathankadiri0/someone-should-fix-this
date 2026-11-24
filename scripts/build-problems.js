#!/usr/bin/env node
// Assigns IDs to new seed lines and builds the record catalog and legacy text list.
// Usage: node scripts/build-problems.js

const fs = require('node:fs');
const path = require('node:path');
const { ID_PATTERN, clean, dedupeKey, problemId } = require('../api/_lib/problem-identity');

const root = path.resolve(__dirname, '..');
const inputPath = path.join(root, 'content', 'problems.txt');
const outputPath = path.join(root, 'problems.json');
const recordsPath = path.join(root, 'seed-problems.json');

function parse(text) {
  const seenIds = new Set();
  const seenTexts = new Set();
  const problems = [];

  for (const [index, raw] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    const separator = raw.indexOf('\t');
    const statement = clean(separator < 0 ? raw : raw.slice(separator + 1));
    const id = separator < 0 ? problemId(statement) : raw.slice(0, separator);
    const key = dedupeKey(statement);
    const line = index + 1;
    if (!ID_PATTERN.test(id)) throw new Error(`Line ${line}: invalid seed ID ${id}`);
    if (!key) throw new Error(`Line ${line}: missing seed text`);
    if (seenIds.has(id)) throw new Error(`Line ${line}: duplicate seed ID ${id}`);
    if (seenTexts.has(key)) throw new Error(`Line ${line}: duplicate seed text`);
    seenIds.add(id);
    seenTexts.add(key);
    problems.push({ id, text: statement, source: 'seed' });
  }

  return problems;
}

function main() {
  if (!fs.existsSync(inputPath)) {
    console.error(`Missing ${path.relative(root, inputPath)}`);
    process.exit(1);
  }

  const input = fs.readFileSync(inputPath, 'utf8');
  const problems = parse(input);

  if (problems.length < 2) {
    console.error(`Need at least 2 problems for the shuffle, found ${problems.length}.`);
    process.exit(1);
  }

  const source = problems.map(({ id, text }) => `${id}\t${text}\n`).join('');
  if (input !== source) fs.writeFileSync(inputPath, source);
  fs.writeFileSync(outputPath, JSON.stringify(problems.map(({ text }) => text), null, 2) + '\n');
  fs.writeFileSync(recordsPath, JSON.stringify(problems, null, 2) + '\n');
  console.log(`Wrote ${problems.length} seeds to problems.json and seed-problems.json`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { parse };
