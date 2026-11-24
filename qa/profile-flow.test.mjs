import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';

test('required profile cannot be skipped or saved without a name and gender', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const saves = [];
    const assets = new Map(await Promise.all(['index.html', 'app.js', 'engagement.js', 'discovery.js', 'theme.js', 'style.css']
      .map(async (name) => [name, await readFile(new URL(`../${name}`, import.meta.url))])));
    await page.route('https://ssft.test/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === '/api/auth/me') {
        return route.fulfill({ json: { user: { id: 'reader', provider: 'google', profileComplete: false } } });
      }
      if (path === '/api/profile') {
        if (request.method() !== 'PUT') return route.fulfill({ json: { profile: {} } });
        const profile = request.postDataJSON();
        saves.push(profile);
        return route.fulfill({ json: { profile } });
      }
      const file = path === '/' ? 'index.html' : path.slice(1);
      const body = assets.get(file);
      if (!body) return route.fulfill({ status: 404 });
      const contentType = path === '/' ? 'text/html' : file.endsWith('.css') ? 'text/css' : 'text/javascript';
      return route.fulfill({ body, contentType });
    });
    await page.goto('https://ssft.test/');
    await page.locator('#sign-out').waitFor();
    await page.locator('#add-problem').click();
    const panel = page.locator('#profile-panel');
    await panel.waitFor();
    assert.equal(await panel.getByRole('button', { name: /skip/i }).count(), 0);
    const save = panel.locator('#profile-save');
    await save.click();
    await panel.locator('#profile-name-error').waitFor();
    await panel.locator('#profile-gender-error').waitFor();
    assert.deepEqual(saves, []);
    await panel.locator('#profile-name').fill('Aoife');
    await save.click();
    await panel.locator('#profile-gender-error').waitFor();
    assert.deepEqual(saves, []);
    await panel.getByRole('radio', { name: 'Woman', exact: true }).check();
    await save.click();
    await page.locator('#writing-panel').waitFor();
    assert.deepEqual(saves, [{ name: 'Aoife', gender: 'female' }]);
  } finally {
    await browser.close();
  }
});
