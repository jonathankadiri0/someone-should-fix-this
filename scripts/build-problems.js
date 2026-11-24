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

function parse(text, pinnedSeeds = []) {
  const pinnedIdsByText = new Map(pinnedSeeds.map(({ id, text }) => [clean(text), id]));
  const seenIds = new Set();
  const seenTexts = new Set();
  const problems = [];

  for (const [index, raw] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const row = raw.trimStart();
    if (!row) continue;
    const line = index + 1;
    const pinned = /^([0-9a-f]{16})\t(.*)$/s.exec(row);
    const statement = clean(pinned?.[2] ?? row);
    if (pinned ? !statement : ID_PATTERN.test(statement)) {
      throw new Error(`Line ${line}: missing seed text for ID ${pinned?.[1] ?? statement}`);
    }
    const id = pinned?.[1] ?? problemId(statement);
    const key = dedupeKey(statement);
    if (!key) throw new Error(`Line ${line}: missing seed text`);
    if (seenIds.has(id)) throw new Error(`Line ${line}: duplicate seed ID ${id}`);
    if (seenTexts.has(key)) throw new Error(`Line ${line}: duplicate seed text`);
    const pinnedId = pinnedIdsByText.get(statement);
    if (pinnedId && id !== pinnedId) {
      throw new Error(`Line ${line}: seed text already has pinned ID ${pinnedId}, not ${id}`);
    }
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
  const pinnedSeeds = fs.existsSync(recordsPath) ? JSON.parse(fs.readFileSync(recordsPath, 'utf8')) : [];
  const problems = parse(input, pinnedSeeds);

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
