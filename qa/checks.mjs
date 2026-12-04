import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const normalize = (text) => text.replace(/\s+/g, ' ').trim();
const entries = (data) => {
  const rows = Array.isArray(data) ? data : data?.problems;
  assert(Array.isArray(rows) && rows.length, 'Expected a nonempty array in the problems JSON');
  return rows.map((row, i) => {
    const value = typeof row === 'string' ? row : row?.text ?? row?.problem ?? row?.title;
    assert(typeof value === 'string' && normalize(value), `Missing text for problem ${i + 1}`);
    return { text: normalize(value), id: typeof row?.id === 'string' ? row.id : undefined };
  });
};

function combinedEntries(catalogs) {
  const ids = new Set();
  const texts = new Set();
  const combined = [];
  for (const { catalog } of catalogs) {
    for (const { id, text } of catalog) {
      const key = text.toLowerCase();
      if (ids.has(id) || texts.has(key)) continue;
      if (id !== undefined) ids.add(id);
      texts.add(key);
      combined.push(text);
    }
  }
  return combined;
}

async function until(probe, message, timeout) {
  const deadline = Date.now() + timeout;
  do {
    const result = await probe();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error(message);
}

export function makeChecks(config, scorePage) {
  const { url, apiMatch, dataMatch, timeout } = config;
  const catalogSource = (requestUrl) => apiMatch(requestUrl) ? 'API'
    : dataMatch(requestUrl.href) ? 'seed JSON' : undefined;
  const screenshot = async (page, save, name) => save(name, await page.screenshot({ timeout }));
  const displayed = async (problem) => normalize(await problem.innerText({ timeout }));
  const checkCardCopy = async (page) => {
    const forbidden = page.getByText(/^(?:No\.\s*\d+(?:\s*·.*)?|AI-generated)$/i).filter({ visible: true });
    assert.equal(await forbidden.count(), 0, 'Found a visible No. n counter or AI-generated label');
  };

  async function open(page, requireCatalog = false) {
    const catalogs = [];
    const pending = new Set();
    let apiRequested = false;
    let lastCatalogActivity = 0;
    const onRequest = (request) => {
      const source = catalogSource(new URL(request.url()));
      if (!source) return;
      apiRequested ||= source === 'API';
      pending.add(request);
      lastCatalogActivity = Date.now();
    };
    const finish = (request) => {
      if (pending.delete(request)) lastCatalogActivity = Date.now();
    };
    const observe = async (response) => {
      const source = catalogSource(new URL(response.url()));
      if (!source) return;
      try {
        if (!response.ok()) return;
        const data = await response.json();
        if (source === 'API' && !Array.isArray(data?.problems)) return;
        catalogs.push({ source, catalog: entries(data) });
      } catch {
        // A failed or unusable response may be followed by a successful fallback.
      } finally {
        finish(response.request());
      }
    };
    page.on('request', onRequest);
    page.on('requestfailed', finish);
    page.on('response', observe);
    try {
      const ui = await openPage(page, requireCatalog, catalogs);
      if (!requireCatalog) return ui;
      await until(() => pending.size === 0 && Date.now() - lastCatalogActivity >= 150,
        'Startup problem catalog requests did not settle', timeout);
      const startup = [ui.matching, ...catalogs.filter((catalog) => catalog !== ui.matching)];
      const source = [...new Set(startup.map(({ source }) => source))].sort().join(' + ');
      const catalog = apiRequested ? combinedEntries(startup) : ui.matching.catalog.map(({ text }) => text);
      return { ...ui, catalog, source, apiRequested };
    } finally {
      page.off('request', onRequest);
      page.off('requestfailed', finish);
      page.off('response', observe);
    }
  }

  async function openPage(page, requireCatalog, catalogs) {
    const navigation = await page.goto(url, { waitUntil: 'load', timeout });
    assert(navigation?.ok(), `Page returned HTTP ${navigation?.status() ?? 'unknown'}`);
    const next = page.getByRole('button', { name: config.nextName, exact: true });
    const back = page.getByRole('button', { name: config.backName });
    let problem;
    if (config.problemSelector) {
      problem = page.locator(config.problemSelector);
    } else {
      for (const selector of ['[data-testid="problem"]', '#problem']) {
        const candidate = page.locator(selector);
        if (await candidate.count()) {
          problem = candidate;
          break;
        }
      }
    }
    const isProblemText = (value) => value && !/^loading(?: problems?)?[.…]*$/i.test(value);
    const matchingCatalog = (value) => catalogs.find(({ catalog }) => catalog.some(({ text }) => text === value));
    if (!problem) {
      if (!requireCatalog) await until(() => catalogs.length, 'No catalog response', timeout).catch(() => {});
      problem = await until(async () => {
        for (const selector of ['[data-testid="problem"]', '#problem', '[aria-label="Problem"]',
          'main blockquote', 'main h1', 'main h2', 'main p']) {
          for (const candidate of await page.locator(selector).all()) {
            if (!await candidate.isVisible()) continue;
            const value = await displayed(candidate);
            if (isProblemText(value) && (matchingCatalog(value) || (!requireCatalog && catalogs.length === 0))) {
              return candidate;
            }
          }
        }
      }, 'No visible problem found; set --problem-selector', timeout);
    }
    await problem.waitFor({ state: 'visible', timeout });
    const { initial, matching } = await until(async () => {
      const initial = await displayed(problem);
      if (!isProblemText(initial)) return;
      const matching = matchingCatalog(initial);
      if (!requireCatalog || matching) return { initial, matching };
    }, requireCatalog ? 'No catalog problem was displayed on load' : 'No initial problem text was displayed', timeout);
    return { page, next, back, problem, initial, matching };
  }

  async function move(ui, action, from, expected) {
    await action();
    const interstitial = ui.page.locator('#problem-card.is-signup, #problem-card.is-newsletter');
    if (await interstitial.isVisible()) {
      await ui.next.click();
      assert(!await interstitial.isVisible(), 'Another one did not dismiss the optional card');
    }
    return until(async () => {
      const actual = await displayed(ui.problem);
      if (actual !== from && actual) {
        if (expected !== undefined) assert.equal(actual, expected, 'Unexpected problem in history');
        return actual;
      }
    }, expected === undefined
      ? 'Navigation did not change the displayed problem (or repeated it consecutively)'
      : 'Navigation did not reach the expected history item', timeout);
  }

  async function bag(ui, clicks) {
    const known = new Set(ui.catalog);
    assert.equal(known.size, ui.catalog.length, 'Problem texts must be unique to verify the shuffle');
    assert(known.size >= 2, 'At least two distinct problems are needed to verify reshuffling');
    let seen = new Set();
    let current = ui.initial;
    for (let i = 0; i <= clicks; i++) {
      if (i) {
        try {
          current = await move(ui, () => ui.next.click(), current);
        } catch (error) {
          throw new Error(`Click ${i}: ${error.message}`);
        }
      }
      assert(known.has(current), `Unknown problem at click ${i}: ${current}`);
      if (ui.apiRequested) await checkCardCopy(ui.page);
      if (seen.size === known.size) seen = new Set();
      assert(!seen.has(current), `Problem repeated at click ${i} before all ${known.size} had shown: ${current}`);
      seen.add(current);
    }
  }

  return [
    {
      title: 'Initial load and console',
      steps: 'Open the page and inspect the initial problem and Chromium console.',
      expected: 'A problem is visible on load, with no console errors.',
      severity: 'blocker',
      run: async ({ page }) => {
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
        const ui = await open(page, true);
        if (ui.apiRequested) await checkCardCopy(page);
        await delay(350);
        assert(!errors.length, errors.join('; '));
        return `Problem from ${ui.matching.source} visible (${ui.initial.length} characters); no console errors.`;
      },
    },
    {
      title: 'Shuffle and reshuffle',
      steps: 'Open the page, then click Another one as many times as the loaded catalog count plus five.',
      expected: 'Every problem appears exactly once per bag, with no adjacent duplicate across reshuffles.',
      run: async ({ page }) => {
        const ui = await open(page, true);
        const clicks = ui.catalog.length + 5;
        await bag(ui, clicks);
        const copy = ui.apiRequested ? ' No visible counter or AI-generated label on any checked card.' : '';
        return `${clicks} clicks for ${ui.catalog.length} problems from ${ui.source}; no early repeats or adjacent duplicates.${copy}`;
      },
    },
    {
      title: 'Back and forward history',
      steps: 'Check Back on initial load, go forward twice, go Back twice, then go forward twice.',
      expected: 'Back is disabled at the first problem; Next walks forward through existing history.',
      run: async ({ page }) => {
        const ui = await open(page);
        assert(await ui.back.isDisabled(), 'Back was enabled on first load');
        const second = await move(ui, () => ui.next.click(), ui.initial);
        const third = await move(ui, () => ui.next.click(), second);
        await move(ui, () => ui.back.click(), third, second);
        await move(ui, () => ui.back.click(), second, ui.initial);
        assert(await ui.back.isDisabled(), 'Back was enabled at the start of history');
        await move(ui, () => ui.next.click(), ui.initial, second);
        await move(ui, () => ui.next.click(), second, third);
        return 'Back disabled at the start; both forward history entries replayed.';
      },
    },
    {
      title: 'Keyboard navigation',
      steps: 'Walk forward using ArrowRight and Space, back using ArrowLeft, then press Space on each focused navigation button.',
      expected: 'All keys work; focused Next moves one entry forward and focused Back moves exactly one entry.',
      run: async ({ page }) => {
        const ui = await open(page);
        await page.evaluate(() => document.activeElement?.blur());
        const press = (key) => () => page.keyboard.press(key);
        const second = await move(ui, press('ArrowRight'), ui.initial);
        const third = await move(ui, press('Space'), second);
        const fourth = await move(ui, () => ui.next.click(), third);
        await move(ui, press('ArrowLeft'), fourth, third);
        await move(ui, press('ArrowLeft'), third, second);
        await move(ui, press('ArrowLeft'), second, ui.initial);
        for (const [button, name] of [[ui.next, 'Another one'], [ui.back, 'Back']]) {
          await move(ui, () => ui.next.click(), ui.initial, second);
          await move(ui, () => ui.next.click(), second, third);
          await button.focus();
          assert(await button.evaluate((el) => document.activeElement === el), `Could not focus ${name}`);
          await press('Space')();
          const afterSpace = await displayed(ui.problem);
          assert(afterSpace === fourth || (button === ui.back && afterSpace === second),
            `Space on focused ${name} did not immediately display the next expected history problem`);
          await delay(150);
          let current = await displayed(ui.problem);
          assert.equal(current, afterSpace, `Space on focused ${name} changed the displayed problem again`);
          let rewind = 0;
          while (!await ui.back.isDisabled() && rewind < 4) {
            current = await move(ui, () => ui.back.click(), current);
            rewind++;
          }
          const oneEntry = rewind === 3 || (button === ui.back && rewind === 1);
          const expectedDirection = button === ui.next ? ' forward' : '';
          assert(await ui.back.isDisabled() && current === ui.initial && oneEntry,
            `Space on focused ${name} did not move exactly one entry${expectedDirection} from history position 3 (Back presses: ${rewind})`);
          assert.equal(afterSpace, rewind === 3 ? fourth : second,
            `Space on focused ${name} displayed the wrong problem for its new history position`);
        }
        return 'Space and both arrows navigated; Space on focused Next and Back moved one entry.';
      },
    },
    {
      title: 'Mobile swipe',
      mobile: true,
      steps: 'Open in mobile Chromium emulation, then swipe left and right across the problem card.',
      expected: 'A left touch swipe advances to another problem; a right swipe returns to the original.',
      run: async ({ page }) => {
        const ui = await open(page);
        const client = await page.context().newCDPSession(page);
        try {
          const swipe = (direction) => async () => {
            await ui.problem.scrollIntoViewIfNeeded();
            const box = await ui.problem.boundingBox();
            assert(box, 'Could not locate the visible problem for a touch swipe');
            const viewport = page.viewportSize();
            const y = Math.round(Math.min(viewport.height - 10, Math.max(10, box.y + box.height / 2)));
            const point = (x) => [{ x, y }];
            const start = Math.round(Math.min(viewport.width - 10, Math.max(10,
              box.x + box.width * (direction < 0 ? 0.85 : 0.15))));
            const end = Math.min(viewport.width - 10, Math.max(10,
              start + direction * Math.round(viewport.width * 0.64)));
            await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(start) });
            for (let i = 1; i <= 8; i++) {
              await delay(16);
              const x = Math.round(start + (end - start) * i / 8);
              await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(x) });
            }
            await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          };
          const second = await move(ui, swipe(-1), ui.initial);
          await move(ui, swipe(1), second, ui.initial);
        } finally {
          await client.detach();
        }
        return 'A left touch swipe advanced and a right touch swipe returned to the initial problem.';
      },
    },
    {
      title: 'Responsive layout and longest problem',
      steps: 'Display the longest catalog problem at viewport widths of 360, 768, and 1440 px.',
      expected: 'No horizontal overflow or clipped problem text; problem text is at least 16 CSS px.',
      run: async ({ page, save }) => {
        const ui = await open(page, true);
        const longest = ui.catalog.reduce((a, b) => a.length >= b.length ? a : b);
        let current = ui.initial;
        for (let i = 1; i < ui.catalog.length && current !== longest; i++) {
          current = await move(ui, () => ui.next.click(), current);
        }
        assert.equal(current, longest, 'Longest problem was not shown in the first bag');
        const failures = [];
        for (const [width, height] of [[360, 800], [768, 1024], [1440, 900]]) {
          await page.setViewportSize({ width, height });
          await ui.problem.scrollIntoViewIfNeeded();
          const results = await ui.problem.evaluate((el) => {
            const size = parseFloat(getComputedStyle(el).fontSize);
            const range = document.createRange();
            range.selectNodeContents(el);
            const regions = [...range.getClientRects()].filter((rect) => rect.width && rect.height);
            const pageOverflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > innerWidth + 1;
            let clipped = !regions.length || regions.some((r) => r.left < -1 || r.right > innerWidth + 1 ||
              r.top < -1 || r.bottom > innerHeight + 1);
            for (let node = el; node; node = node.parentElement) {
              const style = getComputedStyle(node);
              const bounds = node.getBoundingClientRect();
              const left = bounds.left + node.clientLeft;
              const top = bounds.top + node.clientTop;
              if (node.clientWidth && node.clientHeight) {
                clipped ||= regions.some((r) =>
                  (style.overflowX !== 'visible' && (r.left < left - 1 || r.right > left + node.clientWidth + 1)) ||
                  (style.overflowY !== 'visible' && (r.top < top - 1 || r.bottom > top + node.clientHeight + 1)));
              }
            }
            return { size, pageOverflow, clipped };
          });
          const issues = [
            results.pageOverflow && 'horizontal page overflow',
            results.clipped && 'problem text does not fit',
            results.size < 16 && `problem text is ${results.size}px`,
          ].filter(Boolean);
          await screenshot(page, save, `width-${width}`);
          if (issues.length) failures.push(`${width}px: ${issues.join(', ')}`);
        }
        assert(!failures.length, failures.join('; '));
        return `Longest problem (${longest.length} characters) fits at 360, 768 and 1440 px.`;
      },
    },
    {
      title: 'Theme choice and reduced motion',
      steps: 'Emulate a dark device preference, switch to dark mode with the header button, reload, then enable reduced motion and navigate.',
      expected: 'Light is the default, the chosen dark theme survives reload, problem text meets WCAG AA contrast in both themes, and navigation respects reduced motion.',
      run: async ({ page, save }) => {
        await page.emulateMedia({ colorScheme: 'dark' });
        const ui = await open(page);
        const toggle = page.getByRole('button', { name: 'Dark mode' });
        assert.equal(await toggle.getAttribute('aria-pressed'), 'false', 'Expected light mode even on a device set to dark');
        const results = [];
        const failures = [];
        for (const scheme of ['light', 'dark']) {
          if (scheme === 'dark') {
            await toggle.click();
            assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'Dark mode toggle did not turn on');
            await page.reload({ waitUntil: 'load', timeout });
            assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'Dark mode did not persist after reloading');
            await until(() => ui.next.isEnabled(), 'Problem did not load after reloading', timeout);
          }
          try {
            await until(() => ui.problem.evaluate(problemMotionSettled),
              'Problem animation or transition did not settle', timeout);
            const { ratio, threshold, pageLightness, textBackgroundLightness } = await ui.problem.evaluate(measureContrast);
            if (scheme === 'dark') {
              assert(pageLightness < 0.15 && textBackgroundLightness < 0.15, 'Page and problem backgrounds must both be dark');
            } else {
              // The app layout puts the brand purple behind a white card, so only the card has to be light.
              assert(textBackgroundLightness > 0.5, 'Problem card background must start light');
            }
            assert(ratio >= threshold, `${ratio.toFixed(2)}:1 is below ${threshold}:1`);
            results.push(`${scheme} ${ratio.toFixed(2)}:1`);
          } catch (error) {
            failures.push(`${scheme}: ${error.message}`);
          }
          await screenshot(page, save, scheme);
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        let motion = await ui.problem.evaluate(nonzeroMotion);
        await move(ui, () => ui.next.click(), await displayed(ui.problem));
        motion = [...new Set([...motion, ...await ui.problem.evaluate(nonzeroMotion)])];
        if (motion.length) failures.push(`Reduced-motion durations are nonzero: ${motion.join(', ')}`);
        await screenshot(page, save, 'reduced-motion');
        assert(!failures.length, failures.join('; '));
        return `${results.join('; ')}; dark choice persisted after reload; reduced-motion durations are zero.`;
      },
    },
    {
      title: 'Friendly JSON-load error',
      steps: 'Block requests to both the API feed and the configured seed catalog, then reload the page.',
      expected: 'A friendly, visible error message appears instead of a blank or stuck page.',
      run: async ({ page }) => {
        let blocked = 0;
        await page.route((requestUrl) => Boolean(catalogSource(requestUrl)), (route) => {
          blocked++;
          return route.abort('failed');
        });
        await page.goto(url, { waitUntil: 'load', timeout });
        await until(() => blocked, 'No problem catalog request was intercepted', timeout);
        const error = config.errorSelector
          ? page.locator(config.errorSelector)
          : page.getByText(config.errorText);
        const message = await until(async () => {
          for (const candidate of await error.all()) {
            if (await candidate.isVisible()) {
              const value = normalize(await candidate.innerText());
              if (value && config.errorText.test(value)) return value;
            }
          }
        }, 'Problem catalog requests were blocked but no visible friendly error text matched', timeout);
        return `Blocked ${blocked} request(s); visible message: ${message}`;
      },
    },
    {
      title: 'Lighthouse',
      steps: 'Run Lighthouse against the page using its default mobile settings.',
      expected: 'Accessibility is at least 95 and performance is at least 90.',
      run: async ({ save }) => {
        const scores = await scorePage(save);
        const reason = `Accessibility ${scores.accessibility}/100; performance ${scores.performance}/100.`;
        assert(scores.accessibility >= 95 && scores.performance >= 90, reason);
        return reason;
      },
    },
  ];
}

function problemMotionSettled(el) {
  const affectsSample = (animation) =>
    (animation.pending || animation.playState === 'running') &&
    Number.isFinite(animation.effect?.getComputedTiming().endTime);
  if (el.getAnimations({ subtree: true }).some(affectsSample)) return false;
  for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor.getAnimations().some(affectsSample)) return false;
  }
  return true;
}

function measureContrast(el) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const color = (value) => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = ([r, g, b, a], under) => [r, g, b].map((value, i) => value * a + under[i] * (1 - a));
  const luminance = (rgb) => rgb.reduce((sum, value, i) => {
    const c = value / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
  let ratio = Infinity;
  let threshold = 0;
  let textBackgroundLightness = 0;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const range = document.createRange();
    range.selectNode(text);
    const node = text.parentElement;
    const style = getComputedStyle(node);
    if (!text.data.trim() || style.visibility !== 'visible' || !range.getClientRects().length) continue;
    const stack = [];
    let opaque = false;
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      const layer = getComputedStyle(ancestor);
      if (layer.opacity !== '1' || layer.mixBlendMode !== 'normal' || layer.filter !== 'none') {
        throw new Error('Cannot measure contrast on filtered, blended or non-opaque text layers');
      }
      if (opaque) continue;
      if (layer.backgroundImage !== 'none') throw new Error('Cannot measure contrast over a background image or gradient');
      const bg = color(layer.backgroundColor);
      stack.push(bg);
      opaque = bg[3] === 1;
    }
    const background = stack.reverse().reduce((under, bg) => over(bg, under), [255, 255, 255]);
    const fg = luminance(over(color(style.color), background));
    const bg = luminance(background);
    textBackgroundLightness = Math.max(textBackgroundLightness, bg);
    const measured = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    const size = parseFloat(style.fontSize);
    const minimum = size >= 24 || (size >= 18.6667 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
    if (measured / minimum < ratio / threshold) {
      ratio = measured;
      threshold = minimum;
    }
  }
  if (!threshold) throw new Error('No visible problem text to measure');
  const pageLightness = luminance(over(color(getComputedStyle(document.documentElement).backgroundColor), [255, 255, 255]));
  return { ratio, threshold, pageLightness, textBackgroundLightness };
}

function nonzeroMotion(el) {
  const root = el.closest('main') ?? document.body;
  const active = (value) => value.split(',').some((duration) => parseFloat(duration) > 0);
  const results = [];
  for (const node of [document.documentElement, document.body, root, ...root.querySelectorAll('*')]) {
    for (const pseudo of [null, '::before', '::after']) {
      const style = getComputedStyle(node, pseudo);
      if (pseudo && (style.content === 'none' || style.content === 'normal')) continue;
      if ((style.animationName !== 'none' && active(style.animationDuration)) ||
          (style.transitionProperty !== 'none' && active(style.transitionDuration))) {
        results.push(`${node.tagName.toLowerCase()}${pseudo ?? ''}`);
      }
    }
  }
  if (root.getAnimations({ subtree: true }).some((animation) => animation.effect?.getTiming().duration > 0)) {
    results.push('active animation');
  }
  return results;
}
