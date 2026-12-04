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
  const seed = await asset('seed-problems.json');
  const { problems } = JSON.parse(await readFile(new URL('./api-problems.json', import.meta.url), 'utf8'));
  const html = (await asset('index.html')).toString();
  const seedOnly = 'When local libraries change their opening hours, people waste a trip because websites, door signs and public listings all get updated at different times.';
  const combinedSeeds = [
    { ...problems[0], source: 'seed' },
    { id: 'seed-only', text: seedOnly, source: 'seed' },
  ];
  const assets = {
    '/': ['text/html', html],
    '/fallback': ['text/html', html],
    '/combined': ['text/html', html.replace('</main>', '<p>Added by a reader</p></main>')],
    '/forbidden': ['text/html', html.replace('</main>', '<p>AI-generated</p></main>')],
    '/app.js': ['text/javascript', await asset('app.js')],
    '/app-shell.js': ['text/javascript', await asset('app-shell.js')],
    '/theme.js': ['text/javascript', await asset('theme.js')],
    '/discovery.js': ['text/javascript', await asset('discovery.js')],
    '/engagement.js': ['text/javascript', await asset('engagement.js')],
    '/activity-progress.js': ['text/javascript', await asset('activity-progress.js')],
    '/comments.js': ['text/javascript', await asset('comments.js')],
    '/favicon.ico': ['image/x-icon', await asset('favicon.ico')],
    '/manifest.webmanifest': ['application/manifest+json', await asset('manifest.webmanifest')],
    '/assets/app/icon-180.png': ['image/png', await asset('assets/app/icon-180.png')],
    '/style.css': ['text/css', await asset('style.css')],
    '/app.css': ['text/css', await asset('app.css')],
    '/assets/fonts/bricolage-grotesque-latin.woff2': ['font/woff2', await asset('assets/fonts/bricolage-grotesque-latin.woff2')],
    '/assets/fonts/dm-sans-latin.woff2': ['font/woff2', await asset('assets/fonts/dm-sans-latin.woff2')],
    '/api/auth/me': ['application/json', '{"user":null}'],
    '/api/reactions': ['application/json', '{"counts":{}}'],
    '/api/comments': ['application/json', '{"counts":{}}'],
    '/api/activity': ['application/json', '{}'],
    '/api/hot': ['application/json', '{"items":[]}'],
  };
  let upstream = 0;
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost');
    if (pathname === '/api/problems') upstream++;
    if (pathname === '/seed-problems.json') {
      const from = new URL(request.headers.referer || '/', 'http://localhost').pathname;
      const body = from === '/fallback' ? seed : JSON.stringify(from === '/' ? [] : combinedSeeds);
      return response.writeHead(200, { 'Content-Type': 'application/json' }).end(body);
    }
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
    const fallback = await run(process.execPath, [runner, `${url}fallback`, '--output-dir', output, '--api-fixture', invalid]);
    assert.match(fallback.stdout, /PASS 01 .*Problem from seed JSON visible/);
    assert.match(fallback.stdout, new RegExp(`PASS 02 .*clicks for ${JSON.parse(seed).length} problems from seed JSON`));
    assert.match(fallback.stdout, /PASS 06 /);
    assert.match(fallback.stdout, /PASS 08 .*Blocked 2 request\(s\)/);
    const invokeCombined = (name) => run(process.execPath, [runner, `${url}${name}`, '--output-dir', output]);
    const combined = await invokeCombined('combined');
    assert.match(combined.stdout, /PASS 02 .*16 clicks for 11 problems from API \+ seed JSON/);
    assert.match(combined.stdout, /PASS 02 .*No visible counter or AI-generated label/);
    assert.match(combined.stdout, new RegExp(`PASS 06 .*${seedOnly.length} characters`));
    assert.match(combined.stdout, /PASS 08 .*Blocked 2 request\(s\)/);
    await assert.rejects(invokeCombined('forbidden'), (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stdout, /FAIL 01 .*Found a visible No\. n counter or AI-generated label/);
      assert.match(error.stdout, /FAIL 02 .*Found a visible No\. n counter or AI-generated label/);
      return true;
    });
    assert.equal(upstream, 0, 'Both Playwright and Lighthouse must keep feed requests off the server');
    console.log(`Upstream /api/problems requests across both Playwright and Lighthouse runs: ${upstream}`);
  } finally {
    server.close();
    await rm(output, { recursive: true, force: true });
  }
});
