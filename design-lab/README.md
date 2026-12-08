# Design studies

An isolated sample studio at `/design-lab/`. Nothing in the production application
imports it, and it never calls the backend. No new dependencies or build step.

## Reference → direction

The supplied reference says: **three planes**, **one signal colour**, and
**extreme type contrast**. These studies apply those principles to the existing
purple brand, Bricolage Grotesque, DM Sans and problem deck. No creator footage,
voice, music or third-party product designs are reused.

| Study | Back plane | Middle plane | Front plane | Best use |
| --- | --- | --- | --- | --- |
| The signal | Huge neutral FIX THIS | Slightly rotated paper problem card | Purple Next problem | Recommended: closest to the existing discovery experience |
| The editorial | Huge WHAT IF masthead | Rule-separated problem with oversized type | Straight purple action rail | A stronger, more editorial launch direction |
| The deep stack | WORTH FIXING backdrop | Two staggered paper cards | Action rail lifted over the card edge | A dimensional deck and dark-mode direction |

All three have light/dark variants. In the concepts, purple is used only on
interactive controls, never as decorative body copy or badges. Examples come
from the repository's seed catalog; category labels and bylines are concept
copy, not new product data. There are no invented engagement counts.

## Try it

From the repository root, run `python3 -m http.server 8000` and open
`http://localhost:8000/design-lab/`.

- Choose a direction, switch paper, cycle through three problems, or toggle a
  local-only Same here reaction. The bottom navigation is a visual study, not
  working product navigation; the studio states this explicitly.
- Open either motion tile to play, pause or replay. Escape closes the dialog.
- Reduced-motion users get a still until they choose Play or Replay.

## Promo samples

| Film | Format | Storyboard |
| --- | --- | --- |
| A — The signal | 15s, 1080 × 1920, 24fps, silent H.264 | 0–3s hook → 3–7s light discovery → 7–10.5s dark deck → 10.5–15s site CTA |
| B — Problem first | 12s, 1080 × 1920, 24fps, silent H.264 | 0–2.6s “Don’t start with an app” → 2.6–5.2s late invoices → 5.2–8.8s editorial concept → 8.8–12s site CTA |

Both are sound-off-first samples, with generous top/bottom space for social
platform chrome. On-screen product scenes are explicitly labelled concept/sample
content. Exports should be reviewed in the target platform before publication;
these are creative samples, not a claim that the concepts are the live UI.

## Edit and export

`studio.css` owns the visual language. `studio.js` owns sample copy, screen
markup and the deterministic `window.renderFrame(seconds)` timeline.

Render views:

```
/design-lab/?export=ui&concept=signal&theme=light
/design-lab/?export=film&film=signal&t=4.5
/design-lab/?export=film&film=editorial&t=6.5
```

`render.mjs` uses Node's built-in WebSocket/CDP client and an existing Chrome
remote-debugging endpoint. It does not install packages or relaunch Chrome.
Requirements: Node 22+, ffmpeg, Chrome with remote debugging, and the local
static server. The export runner creates its own tab and closes only that tab.

```sh
node design-lab/render.mjs --output /absolute/path/to/exports
# Only six UI screens and eight storyboard stills:
node design-lab/render.mjs --output /absolute/path/to/exports --stills
# Override defaults as needed:
node design-lab/render.mjs --url http://localhost:8000/design-lab/ --cdp http://localhost:9222 --fps 24
```

Rendered MP4s and PNGs are delivered as review attachments, not committed to
the repository. There is no homepage link, production UI change or API change.
