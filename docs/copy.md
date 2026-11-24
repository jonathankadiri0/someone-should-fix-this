# Page copy and look — v1

Product Owner owns this file. Use these strings exactly; if one doesn't fit the layout, ask the Product Owner rather than rewording.

## Strings

| Where | Text |
| --- | --- |
| `<title>` | Someone Should Fix This |
| `<meta name="description">` | One real-world problem worth solving, one at a time. |
| Open Graph title / description | Same as `<title>` / meta description |
| Wordmark (small, top of page) | Someone Should Fix This |
| Card | The problem sentence, exactly as in `problems.json`. No quote marks added, no prefix. |
| Counter (above or below the card) | No. {n} — e.g. "No. 12". `{n}` starts at 1 on page load and is the problem's position in this visit: +1 on next, −1 on back. |
| Next button label | Another one |
| Back button | Visible: ← (arrow only). `aria-label`: Previous problem |
| Hint, devices with a keyboard (`@media (hover: hover)`) | Space for another, ← to go back |
| Hint, touch devices (`@media (hover: none)`) | Swipe for another |
| Loading (before `problems.json` arrives) | Loading… |
| Load error | Couldn't load the problems. Refresh to try again. |
| Empty list (`problems.json` is `[]`) | No problems yet. Which is its own kind of problem. |
| `<noscript>` | This page needs JavaScript to shuffle problems. |
| Card region `aria-label` | Problem |
| `<html lang>` | en |

Nothing else appears on the page: no footer, no links, no credits, no tagline beyond the above.

Copy rules for problem lines in `content/problems.txt` (for whoever writes them):
- One sentence, ending with a full stop, ideally under 140 characters, 200 at most.
- States the problem, not a solution. Plain words, no jargon, no brand names.
- Sentence case; no emoji, no hashtags, no quotes around the line.

## Look

- One card, centered horizontally and vertically, is the only focus. Max width about 40rem; on phones it fills the width with ~1.25rem side margin.
- Problem text is the largest thing on the page: about 1.75rem on phones, 2.5rem on desktop (`clamp()` is fine), line-height ~1.3, left-aligned, `text-wrap: balance` where supported.
- Wordmark, counter and hint are small (~0.875rem) and muted (secondary colour), never competing with the card.
- Controls sit under the card: back arrow on the left, "Another one" on the right as the one primary button. Touch targets at least 44 × 44 px.
- Colours: near-black text on an off-white background (e.g. #111 on #faf9f6); card white with a subtle border or shadow; one accent colour for the primary button only. Text contrast at least 4.5:1.
- Dark mode is required, via `prefers-color-scheme: dark`: near-white text on a near-black background (e.g. #f2f2f2 on #111), card one step lighter (e.g. #1c1c1c), accent kept at 4.5:1 or better. Every string stays readable in both modes.
- Font: system font stack (`system-ui, -apple-system, Segoe UI, Roboto, sans-serif`). No web fonts.
- Motion: a quick fade or slide (≤ 200 ms) between problems is fine. Under `prefers-reduced-motion: reduce` there is no animation at all: the problem swaps instantly.
- No layout jump between short and long problems: controls stay put (reserve card min-height).

## Placeholder problems

Until Jonathan's `content/problems.txt` arrives, use these lines for layout and testing. Replace them all with his file; none of these ship.

```
Placeholder: Pedestrian crossings make people wait even when no cars are coming.
Placeholder: Lost luggage is tracked worse than a takeaway order.
Placeholder: Medical letters arrive by post days after the appointment they announce.
Placeholder: Most public bins are full by midday and nobody knows until they overflow.
Placeholder: Renters lose their deposit with no clear record of the flat's condition at move-in.
Placeholder: Phone chargers in hotel rooms rarely fit the phone you actually have.
Placeholder: Bus stops show a timetable but not when the next bus will actually arrive.
Placeholder: Charity shops throw away donations they have no room to sort.
Placeholder: Placeholder line used to check that a much longer problem statement still fits on a phone screen without truncating, overflowing or pushing the buttons off screen.
Placeholder: Short one.
```
