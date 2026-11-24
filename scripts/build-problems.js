const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const lines = fs.readFileSync(path.join(root, 'content', 'problems.txt'), 'utf8').split(/\r?\n/);
const problems = [...new Set(lines.map(line => line.trim()).filter(Boolean))];

fs.writeFileSync(path.join(root, 'problems.json'), JSON.stringify(problems, null, 2) + '\n');
