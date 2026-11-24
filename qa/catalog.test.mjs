import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const asset = (name) => readFile(new URL(`../${name}`, import.meta.url));
const runner = fileURLToPath(new URL('./run.mjs', import.meta.url));

test('API-first runs use the rendered catalog and never hit the upstream feed', async () => {
  const feedFirst = `
    await (async () => {
      try {
        const response = await fetch("/api/problems?count=10");
        const {problems} = await response.json();
        if (problems.length) return new Response(JSON.stringify(problems.map(({text}) => text)));
      } catch {}
      return fetch("/problems.json");
    })()
  `;
  const app = (await asset('app.js')).toString().replace('await fetch("/problems.json")', feedFirst);
  const seed = await asset('problems.json');
  const { problems } = JSON.parse(await readFile(new URL('./api-problems.json', import.meta.url), 'utf8'));
  const assets = {
    '/': ['text/html', await asset('index.html')],
    '/app.js': ['text/javascript', app],
    '/favicon.ico': ['image/x-icon', await asset('favicon.ico')],
    '/problems.json': ['application/json', seed],
    '/style.css': ['text/css', await asset('style.css')],
    '/assets/fonts/bricolage-grotesque-latin.woff2': ['font/woff2', await asset('assets/fonts/bricolage-grotesque-latin.woff2')],
    '/assets/fonts/dm-sans-latin.woff2': ['font/woff2', await asset('assets/fonts/dm-sans-latin.woff2')],
    '/api/auth/me': ['application/json', '{"user":null}'],
  };
  let upstream = 0;
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost');
    if (pathname === '/api/problems') upstream++;
    if (!Object.hasOwn(assets, pathname)) return response.writeHead(404).end();
    const [type, body] = assets[pathname];
    response.writeHead(200, { 'Content-Type': type }).end(body);
  });
  const output = await mkdtemp(path.join(tmpdir(), 'qa-catalog-test-'));
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/`;
    const invoke = (...args) => run(process.execPath, [runner, url, '--output-dir', output, ...args]);
    const replay = await invoke();
    assert.match(replay.stdout, /PASS 01 .*Problem from API visible/);
    assert.match(replay.stdout, new RegExp(`PASS 02 .*${problems.length + 5} clicks for ${problems.length} problems from API`));
    const longest = Math.max(...problems.map(({ text }) => text.length));
    assert.match(replay.stdout, new RegExp(`PASS 06 .*${longest} characters`));
    assert.match(replay.stdout, /PASS 08 .*Blocked 2 request\(s\)/);
    assert.match(replay.stdout, /Feed: [1-9]\d* request\(s\) replayed/);
    const invalid = path.join(output, 'invalid.json');
    await writeFile(invalid, JSON.stringify(problems));
    const fallback = await invoke('--api-fixture', invalid);
    assert.match(fallback.stdout, /PASS 01 .*Problem from seed JSON visible/);
    assert.match(fallback.stdout, new RegExp(`PASS 02 .*clicks for ${JSON.parse(seed).length} problems from seed JSON`));
    assert.match(fallback.stdout, /PASS 06 /);
    assert.match(fallback.stdout, /PASS 08 .*Blocked 2 request\(s\)/);
    assert.equal(upstream, 0, 'Both Playwright and Lighthouse must keep feed requests off the server');
    console.log(`Upstream /api/problems requests across both Playwright and Lighthouse runs: ${upstream}`);
  } finally {
    server.close();
    await rm(output, { recursive: true, force: true });
  }
});
