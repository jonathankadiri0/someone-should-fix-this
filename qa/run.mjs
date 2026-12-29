import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import lighthouse from 'lighthouse';
import { chromium, devices } from 'playwright';
import { makeChecks } from './checks.mjs';

const apiPath = '/api/problems';
const apiMatch = (url) => url.pathname.replace(/\/$/, '') === apiPath;

const defaults = {
  'next-name': 'Another one',
  'back-name': '^(Back|Previous(?: problem)?)$',
  'data-url': '/(?:seed-)?problems\\.json(?:[?#]|$)',
  'error-text': "^Couldn['’]t load the problems\\. Refresh to try again\\.$",
  'output-dir': '.',
  'timeout-ms': '8000',
};
const optionNames = [
  ...Object.keys(defaults), 'problem-selector', 'error-selector', 'chromium-path', 'api-fixture',
];

function readConfig() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h' },
      ...Object.fromEntries(optionNames.map((name) => [name, { type: 'string' }])) },
  });
  if (values.help) {
    console.log(`Usage: node qa/run.mjs <http(s)://url> [options]
Options (each can also be set as QA_UPPER_SNAKE_CASE):
${optionNames.map((name) => `  --${name} <value>${defaults[name] ? ` (default: ${defaults[name]})` : ''}`).join('\n')}`);
    return null;
  }
  if (positionals.length !== 1) throw new Error('Supply one target URL; use --help for options.');
  const target = new URL(positionals[0]);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('Supply an HTTP(S) URL without embedded credentials.');
  }
  const option = (name) => values[name] ?? process.env[`QA_${name.toUpperCase().replaceAll('-', '_')}`] ?? defaults[name];
  const dataUrl = new RegExp(option('data-url'));
  const timeout = Number(option('timeout-ms'));
  if (!Number.isSafeInteger(timeout) || timeout < 1) throw new Error('--timeout-ms must be a positive integer.');
  return {
    url: target.href,
    displayUrl: target.origin + target.pathname,
    nextName: option('next-name'),
    backName: new RegExp(option('back-name'), 'i'),
    dataMatch: (href) => dataUrl.test(href),
    apiMatch,
    apiFixture: option('api-fixture') ?? new URL('./api-problems.json', import.meta.url),
    errorText: new RegExp(option('error-text'), 'i'),
    errorSelector: option('error-selector'),
    problemSelector: option('problem-selector'),
    executablePath: option('chromium-path') ?? chromium.executablePath(),
    output: path.resolve(option('output-dir')),
    timeout,
  };
}

async function scorePage(config, save) {
  const profile = await mkdtemp(path.join(tmpdir(), 'qa-lighthouse-'));
  const chrome = spawn(config.executablePath, [
    '--headless', '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const closed = new Promise((resolve) => chrome.once('close', resolve));
  try {
    let timer;
    const port = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Chromium did not start its Lighthouse debug server')), 15_000);
      let buffer = '';
      chrome.once('error', reject);
      closed.then((code) => reject(new Error(`Lighthouse Chromium exited with code ${code}`)));
      chrome.stderr.on('data', (chunk) => {
        buffer = (buffer + chunk).slice(-4096);
        const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(buffer);
        if (match) resolve(Number(match[1]));
      });
    }).finally(() => clearTimeout(timer));
    const { lhr } = await lighthouse(config.url, {
      port, logLevel: 'error', onlyCategories: ['accessibility', 'performance'],
      blockedUrlPatterns: [`*${apiPath}*`, '*/api/activity*'],
    });
    const data = lhr.audits['final-screenshot']?.details?.data;
    const screenshot = typeof data === 'string' && /^data:image\/(jpeg|png);base64,(.+)$/.exec(data);
    if (screenshot) await save('mobile', Buffer.from(screenshot[2], 'base64'), screenshot[1]);
    if (lhr.runtimeError) throw new Error(lhr.runtimeError.message);
    const accessibility = lhr.categories.accessibility.score;
    const performance = lhr.categories.performance.score;
    if (accessibility === null || performance === null) throw new Error('Lighthouse did not provide both scores.');
    return { accessibility: accessibility * 100, performance: performance * 100 };
  } finally {
    if (chrome.pid) {
      chrome.kill();
      await Promise.race([closed, delay(2500, undefined, { ref: false })]);
      if (chrome.exitCode === null && chrome.signalCode === null) {
        chrome.kill('SIGKILL');
        await closed;
      }
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

const oneLine = (value) => String(value).replace(/\s+/g, ' ').trim();
const markdown = (value) => oneLine(value).replace(/[\\`*_{}\[\]()<>|&#~]/g, '\\$&');
const redact = (value) => String(value).replace(/(https?:\/\/[^\s?#'"]+)[?#][^\s'"]+/g, '$1?[redacted]');

async function main() {
  const config = readConfig();
  if (!config) return;
  const apiFixture = JSON.parse(await readFile(config.apiFixture, 'utf8'));
  let replayed = 0;
  const screenshots = path.join(config.output, 'screenshots');
  try {
    await mkdir(screenshots, { recursive: true });
  } catch (error) {
    throw new Error(`Could not create the evidence directory: ${error.message}`);
  }

  let browser;
  let startupError;
  try {
    browser = await chromium.launch({ executablePath: config.executablePath });
  } catch (error) {
    startupError = error;
  }
  const cases = makeChecks(config, (save) => scorePage(config, save));
  const results = [];
  try {
    for (const [index, check] of cases.entries()) {
      const id = String(index + 1).padStart(2, '0');
      const files = [];
      const save = async (name, data, ext = 'png') => {
        const filename = `${id}-${name}.${ext}`;
        await writeFile(path.join(screenshots, filename), data);
        files.push(`screenshots/${filename}`);
      };
      let context;
      let page;
      let result;
      try {
        if (index < 8) {
          if (startupError) throw startupError;
          context = await browser.newContext({
            ...(check.mobile ? devices['Pixel 7'] : { viewport: { width: 1280, height: 800 } }),
            serviceWorkers: 'block',
          });
          page = await context.newPage();
          // The first-visit guide has its own test.
          await page.addInitScript(() => localStorage.setItem('ssft:swipe-guide', '1'));
          await page.route(/\/api\/activity(?:\?|$)/, (route) => route.request().method() === 'POST'
            ? route.fulfill({ status: 204 }) : route.continue());
          await page.route(config.apiMatch, async (route) => {
            await route.fulfill({ json: apiFixture });
            replayed++;
          });
          page.setDefaultTimeout(config.timeout);
          page.setDefaultNavigationTimeout(config.timeout);
        }
        result = { pass: true, reason: oneLine(redact(await check.run({ page, save }))) };
      } catch (error) {
        result = { pass: false, reason: oneLine(redact(error.message)) || 'Unknown failure' };
      } finally {
        if (page) {
          try {
            await save('result', await page.screenshot({ timeout: config.timeout }));
          } catch (error) {
            const message = oneLine(redact(error.message));
            result.reason += ` Screenshot unavailable: ${message}`;
          }
        }
        await context?.close();
      }
      results.push({ id, check, files, ...result });
      console.log(`${result.pass ? 'PASS' : 'FAIL'} ${id} ${check.title} — ${oneLine(result.reason).slice(0, 400)}`);
    }
  } finally {
    await browser?.close();
  }
  const failures = results.filter((result) => !result.pass);
  const linkFiles = (files) => files.length
    ? files.map((file) => `[${path.basename(file)}](${file})`).join(', ')
    : 'Unavailable';
  const report = [
    '# Someone Should Fix This — QA report', '',
    `Target: ${markdown(config.displayUrl)}`, '',
    `**${results.length - failures.length}/${results.length} passed** · ${new Date().toISOString()}`, '',
    `Feed policy: ${replayed} API request(s) replayed in Playwright; the feed is blocked in the friendly-error check and in Lighthouse.`, '',
    '| Item | Check | Result | Reason | Screenshots |',
    '| --- | --- | --- | --- | --- |',
    ...results.map(({ id, check, pass, reason, files }) =>
      `| ${id} | ${check.title} | ${pass ? 'PASS' : 'FAIL'} | ${markdown(reason)} | ${linkFiles(files)} |`),
    '',
    ...(failures.length ? ['## Bug reports', '', ...failures.flatMap(({ id, check, reason, files }) => [
      `### Title: ${id} — ${check.title}`, '',
      `- **Steps to reproduce:** On ${markdown(config.displayUrl)}, ${check.steps}`,
      `- **Expected:** ${check.expected}`,
      `- **Actual:** ${markdown(reason)}`,
      `- **Screenshot:** ${linkFiles(files)}`,
      `- **Severity:** ${check.severity ?? 'major'} (suggested; confirm in triage)`, '',
    ])] : []),
  ];
  const reportPath = path.join(config.output, 'qa-report.md');
  await writeFile(reportPath, report.join('\n') + '\n');
  console.log(`Feed: ${replayed} request(s) replayed; blocked for the friendly-error check and Lighthouse.`);
  console.log(`\n${results.length - failures.length}/${results.length} passed — ${reportPath}`);
  process.exitCode = failures.length ? 1 : 0;
}

main().catch((error) => {
  console.error(oneLine(redact(error.message)));
  process.exitCode = 2;
});
