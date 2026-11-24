# Acceptance tests — v1

Product Owner: these are the tests QA signs off against. Each test passes only if every "Then" holds on all four targets unless the test says otherwise:
desktop Chrome, desktop Safari, iOS Safari, Android Chrome — all on the live Vercel URL.

"N" is the number of problems in `problems.json`. Copy strings in quotes must match [copy.md](copy.md) exactly.

## A. Page and card

**AT-01 Page loads**
- When I open the live URL
- Then the page title is "Someone Should Fix This", one card shows one problem sentence, and no counter or "No." number shows anywhere on the page.
- And there are no console errors and no network requests other than the site's own files.

**AT-02 One problem, readable**
- Given any problem in the list, including the longest one
- Then it shows in full on the card (no truncation, no ellipsis, no horizontal scroll) at 320 px wide and at 1440 px wide.

**AT-03 First problem is random**
- When I reload the page 5 times (N ≥ 5)
- Then the first problem is not the same all 5 times.

## B. Next and back

**AT-04 "Another one"**
- When I click or tap "Another one"
- Then a different problem shows.

**AT-05 Back arrow**
- Given I have pressed "Another one" at least once
- When I press the back arrow
- Then the previous problem shows again.

**AT-06 Back at the start**
- Given the first problem of the visit is showing
- Then the back arrow is disabled (visibly dimmed, not clickable, `disabled` or `aria-disabled="true"`) and pressing it or ArrowLeft changes nothing.

**AT-07 Back then forward retraces history**
- Given I have seen five problems (A to E) and press back twice (back on C)
- When I press "Another one" twice
- Then I see D and then E again, in the same order. Only after that does "Another one" deal a new problem.

## C. Shuffle bag

**AT-08 Every problem once per round**
- Starting from a fresh load, press "Another one" N − 1 times (so N problems seen)
- Then all N problems appeared exactly once (no repeats, none missing).

**AT-09 Reshuffle, no repeat across the seam**
- Continue pressing "Another one" through at least 3 full rounds (3 × N problems)
- Then each round of N contains every problem exactly once, and no problem ever shows twice in a row — including problem N of one round and problem 1 of the next.

**AT-10 Small lists**
- With N = 2: problems strictly alternate forever.
- With N = 1: the single problem shows, "Another one" keeps working, and nothing errors. (A repeat is unavoidable here and allowed.)

## D. Keyboard

**AT-11 Next keys**
- When I press Space or ArrowRight
- Then it behaves exactly like one press of "Another one" (exactly one new problem) and the page does not scroll.

**AT-12 Back key**
- When I press ArrowLeft
- Then it behaves exactly like the back arrow.

**AT-13 No double advance**
- Given the "Another one" button has keyboard focus
- When I press Space or Enter once
- Then exactly one new problem shows, not two (pressing back once returns to the problem before).

**AT-14 Focus is visible**
- When I Tab through the page
- Then the back arrow and "Another one" each get a clearly visible focus ring, in that order.

## E. Touch (iOS Safari, Android Chrome only)

**AT-15 Swipe left = next**
- When I swipe left on the card (≥ 50 px horizontal)
- Then it behaves like "Another one".

**AT-16 Swipe right = back**
- When I swipe right on the card
- Then it behaves like the back arrow (and does nothing on the first problem).

**AT-17 Taps and scrolls are not swipes**
- A tap on the card, or a mostly vertical drag, changes nothing.
- Swiping right does not trigger the browser's own back navigation away from the site.
- Double-tapping "Another one" quickly does not zoom the page.

## F. Content pipeline

**AT-18 Build script**
- Given `content/problems.txt` with some blank lines, existing tab-separated ID and text rows, and one new statement without an ID
- When I run `node scripts/build-problems.js`
- Then the source keeps existing IDs and gains an ID for the new seed. `seed-problems.json` contains the records and `problems.json` remains a text-only list, in source order. Running it twice gives the same files.
- If two IDs or normalized statements match, the script fails without updating the catalogs.

**AT-19 README**
- The README tells a non-developer, in numbered steps, how to add a problem to `content/problems.txt`, rebuild `problems.json`, and redeploy (commit and push to `main`; Vercel deploys automatically).

## G. Failure states

**AT-20 Data fails to load**
- Given `problems.json` is missing or invalid
- Then the card shows "Couldn't load the problems. Refresh to try again." and both controls are disabled. No blank card, no uncaught error.

**AT-21 No JavaScript**
- With JavaScript off, the page shows the noscript line from copy.md instead of an empty card.

## H. Scope guard

**AT-22 Nothing outside v1**
- The page has no categories, filters, sign-in, saving or favourites, share buttons, analytics or tracking scripts, cookies, or AI-generated text.
- The repo has no framework, no package install step and no build step for deploy: Vercel serves `index.html`, `style.css`, `app.js`, `problems.json` as static files.

## H2. Modes, motion and quality

**AT-25 Light and dark mode**
- With no saved choice, the page starts in light mode regardless of the OS setting.
- The header theme button switches between light and dark. The choice persists after reload and on legal and share pages.
- Every string (card, hint, button, error) is readable with contrast of at least 4.5:1 in both modes.
- Disabled controls (Back on the first problem, "Another one" in the error or empty state) are exempt from the 4.5:1 check, as in WCAG 1.4.3. AT-06 covers how they look: visibly dimmed.

**AT-26 Reduced motion**
- With "reduce motion" on in the OS (`prefers-reduced-motion: reduce`)
- When I go next or back
- Then the problem swaps instantly, with no fade, slide or other animation.

**AT-27 Lighthouse**
- Lighthouse (mobile preset, incognito) on the live URL scores Accessibility ≥ 95 and Performance ≥ 90.

## I. Look and copy sign-off (Product Owner)

**AT-23 Copy matches**
- Every visible string, the page title, meta description and every `aria-label` match [copy.md](copy.md) word for word.

**AT-24 Look matches**
- The page matches the look rules in [copy.md](copy.md#look): one centered card is the focus, problem text is the largest thing on the page, the hint is small and quiet, and nothing else competes for attention, on both a phone and a desktop.
