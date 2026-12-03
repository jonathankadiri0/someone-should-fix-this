import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';

test('a comment posted while the list is still loading stays visible after the slow load finishes', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    const assets = new Map(await Promise.all(['index.html', 'app.js', 'engagement.js', 'discovery.js', 'comments.js', 'theme.js', 'style.css', 'app.css', 'seed-problems.json']
      .map(async (name) => [name, await readFile(new URL(`../${name}`, import.meta.url))])));
    let releaseList;
    const listGate = new Promise((resolve) => { releaseList = resolve; });
    await page.route('https://ssft.test/**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (path === '/api/auth/me') {
        return route.fulfill({ json: { user: { id: 'reader', name: 'Aoife Byrne', provider: 'google', profileComplete: true }, comments: true } });
      }
      if (path === '/api/comments' && request.method() === 'GET') {
        if (url.searchParams.has('ids')) return route.fulfill({ json: { counts: {} } });
        await listGate;
        return route.fulfill({ json: { comments: [] } });
      }
      if (path === '/api/comments') {
        const { problemId, body } = request.postDataJSON();
        assert.ok(problemId);
        return route.fulfill({ status: 201, json: { comment: { id: '11111111-1111-4111-8111-111111111111', body, createdAt: new Date().toISOString(), authorName: 'Aoife', mine: true } } });
      }
      const file = path === '/' ? 'index.html' : path.slice(1);
      const body = assets.get(file);
      if (!body) return route.fulfill({ status: 404 });
      const contentType = path === '/' ? 'text/html' : file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/javascript';
      return route.fulfill({ body, contentType });
    });
    await page.goto('https://ssft.test/');
    const button = page.locator('#comments-button');
    await page.waitForFunction(() => !document.querySelector('#comments-button').disabled);
    await button.click();
    await page.locator('#comments-form').waitFor();
    await page.locator('#comments-input').fill('Text people when the bins are late.');
    await page.locator('#comments-submit').click();
    const posted = page.locator('.comment:not(.is-pending)', { hasText: 'Text people when the bins are late.' });
    await posted.waitFor();
    releaseList();
    await page.waitForFunction(() => document.querySelector('#comments-status').dataset.state === 'ready' && !document.querySelector('.comment.is-pending'));
    await page.waitForTimeout(300);
    assert.equal(await posted.count(), 1);
    assert.equal(await page.locator('#comments-status').textContent(), '');
    assert.equal(await page.locator('#comments-count').textContent(), '1');
  } finally {
    await browser.close();
  }
});
