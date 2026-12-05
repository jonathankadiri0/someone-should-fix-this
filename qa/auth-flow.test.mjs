import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';

test('the shared sign-in panel only shows enabled providers and email returns to the current flow', async () => {
  const browser = await chromium.launch({ executablePath: process.env.QA_CHROMIUM_PATH });
  try {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const page = await context.newPage();
    const assets = new Map(await Promise.all(['index.html', 'app.js', 'app-shell.js', 'activity-progress.js', 'engagement.js',
      'discovery.js', 'comments.js', 'theme.js', 'style.css', 'app.css', 'seed-problems.json']
      .map(async (name) => [name, await readFile(new URL(`../${name}`, import.meta.url))])));
    const [problem] = JSON.parse(assets.get('seed-problems.json'));
    let providers = { google: true, github: false, email: false };
    let user = null;
    let savedName = null;
    const emailRequests = [];
    const codeRequests = [];
    const wrongGuesses = new Map();
    let expiredChallenge;
    let limitEmailRequests = false;
    const challengeFor = (requestNumber) => String(requestNumber).padStart(43, 'A');
    const nameToken = 'B'.repeat(43);
    await context.route('https://ssft.test/**', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (path === '/api/auth/me') return route.fulfill({ json: { user, providers, comments: true } });
      if (path === '/api/auth/email') {
        if (limitEmailRequests) return route.fulfill({ status: 429, json: { error: 'rate_limited' } });
        emailRequests.push(request.postDataJSON());
        return route.fulfill({ status: 202, json: { challenge: challengeFor(emailRequests.length) } });
      }
      if (path === '/api/auth/email/callback') {
        const verification = request.postDataJSON();
        codeRequests.push(verification);
        if (verification.nameToken === nameToken) {
          if (!verification.name.trim()) return route.fulfill({ status: 400, json: { error: 'invalid_name' } });
          savedName = verification.name;
          user = { id: 'reader', provider: 'email', name: savedName, profileComplete: false };
          return route.fulfill({ json: { returnTo: emailRequests.at(-1).return } });
        }
        if (verification.challenge === expiredChallenge) {
          return route.fulfill({ status: 400, json: { error: 'email_code_expired' } });
        }
        if (verification.code !== '012345') {
          const attempts = (wrongGuesses.get(verification.challenge) ?? 0) + 1;
          wrongGuesses.set(verification.challenge, attempts);
          const json = attempts < 5 ? { error: 'invalid_email_code', attemptsLeft: 5 - attempts }
            : { error: 'email_code_exhausted' };
          return route.fulfill({ status: 400, json });
        }
        if (savedName && emailRequests.at(-1).email === 'reader@example.test') {
          user = { id: 'reader', provider: 'email', name: savedName, profileComplete: false };
          return route.fulfill({ json: { returnTo: emailRequests.at(-1).return } });
        }
        return route.fulfill({ json: { nameToken } });
      }
      if (path === '/api/problems') {
        return route.fulfill({ json: url.searchParams.has('id') ? { problem } : { problems: [problem] } });
      }
      if (path === '/api/comments') {
        return route.fulfill({ json: url.searchParams.has('ids') ? { counts: {} } : { comments: [] } });
      }
      const file = path === '/' ? 'index.html' : path.slice(1);
      const body = assets.get(file);
      if (!body) return route.fulfill({ status: 404 });
      const contentType = path === '/' ? 'text/html' : file.endsWith('.css') ? 'text/css'
        : file.endsWith('.json') ? 'application/json' : 'text/javascript';
      return route.fulfill({ body, contentType });
    });
    await page.goto('https://ssft.test/');
    await page.locator('#add-problem').click();
    await page.locator('#google-sign-in').waitFor();
    assert.equal(await page.locator('#github-sign-in').isVisible(), false);
    assert.equal(await page.locator('#email-sign-in').isVisible(), false);

    providers = { google: false, github: false, email: false };
    await page.reload();
    await page.locator('#add-problem').click();
    await page.locator('#sign-in-unavailable').waitFor();
    assert.equal(await page.locator('#google-sign-in').isVisible(), false);
    assert.equal(await page.locator('#you-account').evaluate(({ hidden }) => hidden), true);

    providers = { google: true, github: true, email: true };
    await page.reload();
    await page.locator('.tab-bar a[href="#you"]').click();
    await page.locator('#you-theme').click();
    await page.locator('#you-account').click();
    await page.locator('#github-sign-in').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    assert.deepEqual(await page.locator('.sign-in-options button').allTextContents(),
      ['Continue with Google', 'Continue with GitHub', 'Email me a code']);
    await page.locator('#dialog-cancel').click();
    await page.locator('.tab-bar a[href="#discover"]').click();
    await page.locator('#comments-button').click();
    await page.locator('#comments-sign-in').click();
    await page.getByLabel('Email address', { exact: true }).fill('reader@example.test');
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await page.getByRole('heading', { name: 'Check your inbox' }).waitFor();
    assert.equal(await page.getByLabel('Email address', { exact: true }).isVisible(), false);
    assert.equal(await page.getByLabel('6-digit code').evaluate((input) => input === document.activeElement), true);
    assert.equal(emailRequests.length, 1);
    assert.equal(emailRequests[0].email, 'reader@example.test');
    assert.equal(emailRequests[0].weeklyOptIn, false);
    assert.equal(emailRequests[0].timezone, await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone));
    const returnTo = new URL(emailRequests[0].return, page.url());
    assert.equal(returnTo.searchParams.get('comments'), problem.id);
    assert.equal(returnTo.hash, new URL(page.url()).hash);

    const codeInput = page.getByLabel('6-digit code');
    const verifyCode = page.getByRole('button', { name: 'Verify code', exact: true });
    for (const invalidCode of ['01234a', '012 34']) {
      await codeInput.fill(invalidCode);
      assert.equal(await codeInput.evaluate((input) => input.validity.patternMismatch), true);
      await verifyCode.click();
      assert.equal(codeRequests.length, 0);
    }
    await codeInput.fill('111111');
    await page.getByRole('button', { name: 'Verify code', exact: true }).click();
    await page.getByText('That code didn’t work.', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Back to email' }).click();
    assert.equal(await page.getByLabel('Email address', { exact: true }).inputValue(), 'reader@example.test');
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await codeInput.waitFor();
    assert.equal(emailRequests.at(-1).replaces, challengeFor(1));
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://ssft.test' });
    await page.evaluate(() => navigator.clipboard.writeText('012345'));
    await codeInput.press('Control+v');
    assert.equal(await codeInput.inputValue(), '012345');
    await page.getByRole('button', { name: 'Verify code', exact: true }).click();
    await page.getByRole('heading', { name: 'What should we call you?' }).waitFor();
    const name = page.locator('#email-name');
    assert.equal(await name.evaluate((input) => input === document.activeElement), true);
    await name.fill('   ');
    await page.getByRole('button', { name: 'Save name and sign in' }).click();
    await page.getByText('Enter a name up to 100 characters.').waitFor();
    const readerName = 'Ada <script type="text/plain">Example</script> 🌟';
    await name.fill(readerName);
    await page.getByRole('button', { name: 'Save name and sign in' }).click();
    await page.locator('#comments-form').waitFor();
    assert.equal(await page.locator('#problem').textContent(), problem.text);
    assert.equal(await page.locator('#comments-sign-in').isVisible(), false);
    assert.deepEqual(codeRequests, [{ challenge: challengeFor(1), code: '111111' },
      { challenge: challengeFor(2), code: '012345' },
      { nameToken, name: '   ' }, { nameToken, name: readerName }]);

    user = null;
    await page.reload();
    await page.getByText(problem.text, { exact: true }).waitFor();
    for (let i = 0; i < 5; i++) await page.locator('#next-button').click();
    await page.locator('#signup-card').waitFor();
    await page.getByLabel('Email for the sign-in code').fill('card@example.test');
    await page.locator('#card-weekly-optin').check();
    await page.locator('#card-email button').click();
    await page.getByRole('heading', { name: 'Check your inbox' }).waitFor();
    assert.equal(emailRequests.at(-1).email, 'card@example.test');
    assert.equal(emailRequests.at(-1).weeklyOptIn, true);
    assert.match(emailRequests.at(-1).return, /^\/\?signup_card=.+\.5$/);
    const cardReturnTo = emailRequests.at(-1).return;
    const dialogOptIn = page.locator('#dialog-weekly-optin');
    const resendCode = page.locator('#submission-dialog').getByRole('button', { name: 'Email me a code' });
    await page.getByRole('button', { name: 'Back to email' }).click();
    assert.equal(await dialogOptIn.isChecked(), true);
    await resendCode.click();
    await page.getByRole('heading', { name: 'Check your inbox' }).waitFor();
    assert.equal(emailRequests.at(-1).email, 'card@example.test');
    assert.equal(emailRequests.at(-1).return, cardReturnTo);
    assert.equal(emailRequests.at(-1).weeklyOptIn, true);
    assert.equal(emailRequests.at(-1).replaces, challengeFor(3));
    await page.getByRole('button', { name: 'Back to email' }).click();
    await dialogOptIn.uncheck();
    await resendCode.click();
    await page.getByRole('heading', { name: 'Check your inbox' }).waitFor();
    assert.equal(emailRequests.at(-1).weeklyOptIn, false);
    assert.equal(emailRequests.at(-1).replaces, challengeFor(4));
    await page.locator('#dialog-cancel').click();
    await page.locator('#back-button').click();
    await page.locator('#signup-card').waitFor({ state: 'hidden' });
    await page.locator('#next-button').click();
    await page.locator('.tab-bar a[href="#you"]').click();
    assert.equal(await page.locator('#you-total').textContent(), '5');
    const youUrl = page.url();
    assert.equal(new URL(youUrl).hash, '#you');
    await page.locator('#you-account').click();
    await page.getByLabel('Email address', { exact: true }).fill('reader@example.test');
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await page.getByLabel('6-digit code').fill('012345');
    await page.getByRole('button', { name: 'Verify code', exact: true }).click();
    assert.equal(new URL(emailRequests.at(-1).return, youUrl).href, youUrl);
    assert.equal(emailRequests.at(-1).replaces, undefined);
    await page.locator('#you-account').filter({ hasText: /^Sign out$/ }).waitFor({ timeout: 5000 });
    assert.equal(page.url(), youUrl);
    assert.equal(await page.locator('#submission-dialog').isVisible(), false);

    user = null;
    await page.goto('https://ssft.test/');
    await page.locator('#add-problem').click();
    await page.getByLabel('Email address', { exact: true }).fill('reader@example.test');
    await page.getByRole('button', { name: 'Email me a code' }).click();
    await codeInput.fill('012345');
    assert.equal(new URL(emailRequests.at(-1).return, page.url()).searchParams.get('add'), '1');
    await verifyCode.click();
    await page.getByRole('heading', { name: 'A bit about you' }).waitFor();
    assert.equal(await page.locator('#profile-name').inputValue(), readerName);

    user = null;
    await page.setViewportSize({ width: 390, height: 664 });
    await page.goto('https://ssft.test/');
    await page.locator('#add-problem').click();
    const longEmail = `${'w'.repeat(64)}@example.test`;
    const dialog = page.locator('#submission-dialog');
    const emailInput = dialog.getByLabel('Email address', { exact: true });
    const requestCode = dialog.getByRole('button', { name: 'Email me a code' });
    await emailInput.fill(longEmail);
    const weeklyOptIn = dialog.locator('#dialog-weekly-optin');
    await weeklyOptIn.check();
    await requestCode.click();
    await codeInput.waitFor();
    const description = dialog.locator('#account-description');
    assert.equal(await description.textContent(), `Enter the code we sent to ${longEmail}.`);
    assert.ok(await description.evaluate((element) => element.scrollWidth <= element.clientWidth));
    assert.ok(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth));

    const lockedChallenge = challengeFor(emailRequests.length);
    for (let left = 4; left >= 0; left--) {
      await codeInput.fill('111111');
      await verifyCode.click();
      const message = left === 0 ? 'Too many tries. Request a new code.'
        : `That code didn’t work. ${left} ${left === 1 ? 'try' : 'tries'} left.`;
      await dialog.getByText(message, { exact: true }).waitFor();
    }
    assert.equal(await codeInput.isVisible(), false);
    assert.equal(await emailInput.inputValue(), longEmail);
    assert.equal(await weeklyOptIn.isChecked(), true);
    assert.equal(await requestCode.evaluate((button) => document.activeElement === button), true);
    await requestCode.click();
    await codeInput.waitFor();
    assert.equal(emailRequests.at(-1).replaces, lockedChallenge);

    expiredChallenge = challengeFor(emailRequests.length);
    await codeInput.fill('012345');
    await verifyCode.click();
    await dialog.getByText('That code expired or was already used. Request a new code.', { exact: true }).waitFor();
    assert.equal(await codeInput.isVisible(), false);
    await requestCode.click();
    await codeInput.waitFor();
    assert.equal(emailRequests.at(-1).replaces, expiredChallenge);

    limitEmailRequests = true;
    await dialog.getByRole('button', { name: 'Back to email' }).click();
    await requestCode.click();
    await dialog.getByText('Too many code requests. Try again later.', { exact: true }).waitFor();
    assert.equal(await codeInput.isVisible(), false);
  } finally {
    await browser.close();
  }
});
