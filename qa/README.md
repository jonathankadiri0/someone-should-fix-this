# Someone Should Fix This — QA harness

Run this against each PR preview before merging and once more against the live URL after deploy. A local HTTP server running the app works too. These QA dependencies are separate from the static app and are not a Vercel build step.

```sh
npm ci --prefix qa
npm exec --prefix qa -- playwright install chromium
node qa/run.mjs https://your-preview.example --output-dir qa-results/preview
node qa/run.mjs https://your-production.example --output-dir qa-results/live
```

Requires Node.js 22.19+ and Playwright Chromium. On Linux, use Playwright's usual `install --with-deps chromium` if browser system libraries are missing. Run trusted previews in an isolated QA environment: Chromium runs headless with its sandbox disabled by default.

The runner emits nine PASS/FAIL lines, saves `qa-report.md` and `screenshots/` in the current directory (or `--output-dir`), and exits 0 for nine passes, 1 for any failed item, or 2 if it cannot write a report or the invocation is invalid. Save reports for different URLs to separate directories. The report includes screenshots of the three viewport widths, light/dark/reduced-motion states, and the page after each check where a screenshot is available. Send the written checklist to the lead; the failure sections follow the required bug report format for Frontend or Backend. Confirm severity with the team: blockers and majors must be fixed before 13:45 Dublin; record confirmed minors in the app README under **Known issues**.

Run `node --test qa/catalog.test.mjs` to verify replay, seed fallback and zero upstream feed requests against a local server.

| Option | Environment | Default / format |
| --- | --- | --- |
| `--problem-selector` | `QA_PROBLEM_SELECTOR` | CSS selector for one current problem; tries `[data-testid="problem"]`, `#problem`, then visible `[aria-label="Problem"]`, `main blockquote`, `main h1`, `main h2`, `main p` |
| `--next-name` | `QA_NEXT_NAME` | Exact accessible button name, `Another one` |
| `--back-name` | `QA_BACK_NAME` | Case-insensitive regex for Back, Previous, or Previous problem |
| `--data-url` | `QA_DATA_URL` | Regex for the seed catalog request URL, defaults to matching `/problems.json` with optional query string |
| `--api-fixture` | `QA_API_FIXTURE` | JSON response body to replay for `/api/problems` (default: [bundled response](api-problems.json)) |
| `--error-selector` | `QA_ERROR_SELECTOR` | Optional CSS selector limiting where the friendly error may appear |
| `--error-text` | `QA_ERROR_TEXT` | Case-insensitive regex for “Couldn't load the problems. Refresh to try again.” |
| `--timeout-ms` | `QA_TIMEOUT_MS` | Per Playwright action/wait, 8000 ms |
| `--output-dir` | `QA_OUTPUT_DIR` | Current directory |
| `--chromium-path` | `QA_CHROMIUM_PATH` | Playwright's installed Chromium; optional absolute path to another Chromium binary |

CLI values override environment values. See `node qa/run.mjs --help` for default patterns.

- Initial load, shuffle and layout use the browser response matching the displayed problem, whether that came from `/api/problems` or the seed JSON. Expected data is an array (or `{ "problems": [...] }`) of distinct strings or objects with a `text`, `problem`, or `title` field. Text is matched after whitespace normalization.
- The Playwright checks replay the same response for every API feed request, including prefetches, rather than using the shared generation budget. The bundled response was captured from the local handler with storage and generation unconfigured. To verify client-side seed fallback explicitly, pass an API fixture containing `{"problems":[]}`. The friendly-error check blocks both sources; it cannot test a catalog bundled at build time.
- The mobile swipe check sends left and right touch gestures across the problem. Layout considers horizontal page overflow, viewport or ancestor clipping, and a 16 CSS-pixel font floor as a readability proxy. Theme checks use WCAG AA contrast for problem text against solid backgrounds and report backgrounds the calculation cannot evaluate. Motion checks inspect computed CSS durations and active animations with reduced motion enabled.
- Lighthouse runs against a fresh Chromium profile with default mobile settings and the API feed blocked, so it measures the seed path without using the shared generation budget. Performance can vary with the host and network; investigate real threshold failures rather than rounding up. The thresholds are accessibility 95 and performance 90.
