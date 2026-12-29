import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';

test('a comment posted while the list is still loading stays visible after the slow load finishes', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.addInitScript(() => localStorage.setItem('ssft:swipe-guide', '1'));
    const assets = new Map(await Promise.all(['index.html', 'app.js', 'activity-progress.js', 'engagement.js', 'discovery.js', 'comments.js', 'theme.js', 'style.css', 'app.css', 'seed-problems.json']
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

test('a list load that returns the saved comment before its 201 leaves one copy and a count of 1', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.addInitScript(() => localStorage.setItem('ssft:swipe-guide', '1'));
    const assets = new Map(await Promise.all(['index.html', 'app.js', 'activity-progress.js', 'engagement.js', 'discovery.js', 'comments.js', 'theme.js', 'style.css', 'app.css', 'seed-problems.json']
      .map(async (name) => [name, await readFile(new URL(`../${name}`, import.meta.url))])));
    const saved = { id: '22222222-2222-4222-8222-222222222222', body: 'Put the timetable on the stop.', createdAt: new Date().toISOString(), authorName: 'Aoife', mine: true };
    let postSaved;
    const postReceived = new Promise((resolve) => { postSaved = resolve; });
    let listSent;
    const listDone = new Promise((resolve) => { listSent = resolve; });
    await page.route('https://ssft.test/**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (path === '/api/auth/me') {
        return route.fulfill({ json: { user: { id: 'reader', name: 'Aoife Byrne', provider: 'google', profileComplete: true }, comments: true } });
      }
      if (path === '/api/comments' && request.method() === 'GET') {
        if (url.searchParams.has('ids')) return route.fulfill({ json: { counts: {} } });
        await postReceived;
        await route.fulfill({ json: { comments: [saved] } });
        return listSent();
      }
      if (path === '/api/comments') {
        postSaved();
        await listDone;
        await new Promise((resolve) => setTimeout(resolve, 300));
        return route.fulfill({ status: 201, json: { comment: saved } });
      }
      const file = path === '/' ? 'index.html' : path.slice(1);
      const body = assets.get(file);
      if (!body) return route.fulfill({ status: 404 });
      const contentType = path === '/' ? 'text/html' : file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/javascript';
      return route.fulfill({ body, contentType });
    });
    await page.goto('https://ssft.test/');
    await page.waitForFunction(() => !document.querySelector('#comments-button').disabled);
    await page.locator('#comments-button').click();
    await page.locator('#comments-form').waitFor();
    await page.locator('#comments-input').fill(saved.body);
    await page.locator('#comments-submit').click();
    await listDone;
    await page.waitForFunction(() => !document.querySelector('.comment.is-pending'));
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.comment', { hasText: saved.body }).count(), 1);
    assert.equal(await page.locator('#comments-count').textContent(), '1');
    assert.equal(await page.locator('#comments-button').getAttribute('aria-label'), 'Comments, 1 comment');
  } finally {
    await browser.close();
  }
});
