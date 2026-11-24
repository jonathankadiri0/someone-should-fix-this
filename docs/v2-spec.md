# v2 spec: generated problems, sign-in, submissions

Product Owner owns this file. v1 still holds: [acceptance-tests.md](acceptance-tests.md) AT-01 to AT-27 and every string in [copy.md](copy.md). The v1 card and layout are the base, and v2 only adds to them.

## 1. What v2 adds

1. **Endless, generated problems.** When the shuffle runs low, the site generates new problems with AI. Every new problem goes through the same check as user submissions. Approved ones join the shared pool for everyone.
2. **Sign-in.** One provider: **Sign in with Google**. If Google credentials can't be set up quickly, use Sign in with GitHub with the same flow and copy, changing only the provider name.
3. **Submissions.** A signed-in user writes one problem sentence. An automatic check decides at once whether it is a valid problem. If it is, it goes on the site straight away.

Still out of scope: profiles, editing or deleting your own submissions, a "my submissions" list, voting, reporting, comments, categories, sharing, notifications, email, analytics. Only Jonathan removes problems (see §6).

## 2. The pool and the shuffle

- **Pool** = curated (`problems.json`) + approved submissions + approved generated problems. Each problem has `id`, `text` and `source` (`curated` | `submitted` | `generated`).
- On load, the client gets the whole pool and deals it with the v1 shuffle bag. If the API fails, it falls back to `/problems.json`, so the site always works like v1.
- **Top-ups:** when 3 or fewer undealt problems are left in the bag, the client asks in the background for a generated batch of up to 10. New problems not already in the pool are shuffled into what is left of the current bag. While generation works, the user never reaches a reshuffle, so nothing repeats.
- **Generation unavailable** (error, daily cap, no key): the bag reshuffles exactly as in v1. There is still never the same problem twice in a row.
- **Caught up:** if the user presses next with an empty bag while a batch is loading, the card shows "Finding another one…" for up to 5 s. After that it falls back to a reshuffle. The counter does not move until a problem shows.
- **History is unchanged from v1.** History is what this visitor has seen. Back retraces it. Next after Back replays the problems already seen before it deals a new one. Batches arriving never change problems already in history. The counter keeps counting from No. 1 for the whole visit.
- **Your own submission:** after approval, "See it" makes it the next card. It is added to history like any dealt problem and is removed from the bag, so it doesn't come up again this round.

## 3. Validation (submissions and generated problems)

Order: server-side pre-checks first, then the AI check, and accept only when both pass. The server enforces every rule. Client checks only make the UI faster.

**Pre-checks (deterministic)**
- 20 to 200 characters after trimming. One sentence: no sentence-ending `.`, `!` or `?` before the end.
- No URLs, email addresses, phone numbers or @handles. Not mostly capital letters.
- Not a duplicate. Compare lowercased text with punctuation and repeated spaces removed, and any leading "Placeholder:" ignored.
- Ends in a question mark → `question`.

**AI check:** the problem must:
- be a real-world problem that many people share, not one person's situation;
- state the problem, not a solution, an app idea or a pitch;
- not name or target any person, company or group;
- contain no hate, harassment, sexual, violent or illegal content, and no partisan political opinion;
- be clear enough to understand on its own.

**Result:** `approved`, or `rejected` with one reason code from the list in §5. No free-text reasons, so the copy stays consistent.

**On approval, normalise:** trim, collapse spaces, capitalise the first letter, and end with a full stop if there is none. Store it with `source: submitted` and the submitter's user id. The user id is never shown publicly.

**Generated problems** are asked to follow the copy.md rules for problem lines. They go through the same pre-checks and AI check, and only approved ones are stored, with `source: generated`.

**Limits (env-configurable):** 5 submissions per user per hour and 20 per day. Generation is capped at 100 batches per day across all users. Submission checks time out after 15 s, which counts as "checker unavailable".

## 4. Sign-in and submission flow

**Header** (right side, same small muted style as the wordmark):
- Signed out: "Add a problem".
- Signed in: "Add a problem" · "Sign out".

The sign-in lasts across reloads until "Sign out" or the session expires.

**Panel:** a dialog. On desktop it is centered, about 32rem wide. On phones it is a full-width bottom sheet that stays usable with the on-screen keyboard open. While it is open:
- focus stays inside it, and Esc or "Cancel" closes it;
- focus then returns to "Add a problem";
- Space, the arrow keys and swipes do not change the card.

**States**
1. **Signed out:** the panel shows the sign-in prompt and "Sign in with Google". After sign-in, the user returns to the page with the panel open in its signed-in state.
2. **Writing:** a label, a textarea with placeholder text, a live character count and the rules line. The submit button is disabled until there are 20 to 200 characters; typing past 200 is blocked.
3. **Checking:** the button reads "Checking…" and is disabled, and the textarea is read-only.
4. **Approved:** shows the success message plus "See it" and "Add another".
5. **Rejected:** shows the reason. The text stays in the box for editing, and the button reads "Try again".
6. **Duplicate:** shows the duplicate message plus "See it", which shows the existing problem as the next card.
7. **Limited / unavailable / expired:** shows the matching message, and the text is kept.

**Card:** the counter line gains a source tag. Curated problems have none.
- `No. 12 · Added by a reader`
- `No. 12 · AI-generated`

No names, photos or emails are shown anywhere public.

## 5. Copy

| Where | Text |
| --- | --- |
| Header link | Add a problem |
| Header, signed in | Sign out |
| Panel title | Add a problem |
| Signed-out prompt | Sign in to add a problem. We only use your account to stop spam; your name is never shown. |
| Sign-in button | Sign in with Google |
| Textarea label | Your problem |
| Textarea placeholder | One sentence about something that should be fixed. |
| Character count | {n}/200 |
| Rules line | One sentence. Describe the problem, not a fix. No names or links. |
| Submit button | Check and add |
| Submit button, checking | Checking… |
| Cancel button | Cancel |
| Approved | Added. It's in the shuffle now. |
| Approved buttons | See it · Add another |
| Rejected prefix | Not added: {reason} |
| Retry button | Try again |
| Duplicate | That one's already on the site. |
| Rate limited | That's the limit for now. Try again in an hour. |
| Checker unavailable | We couldn't check it right now. Try again in a minute. |
| Sign-in expired | Your sign-in expired. Sign in again to add a problem. |
| Sign-in failed | Sign-in didn't work. Try again. |
| Card, waiting for a batch | Finding another one… |
| Source tag, submitted | Added by a reader |
| Source tag, generated | AI-generated |

Rejection reasons (`{reason}` above):

| Code | Text |
| --- | --- |
| `too_short` | It's too short. Say a bit more about the problem. |
| `too_long` | Keep it under 200 characters. |
| `not_one_sentence` | Keep it to one sentence. |
| `question` | Write it as a statement, not a question. |
| `has_link_or_contact` | Leave out links, emails, phone numbers and handles. |
| `shouting` | Please don't write it in capitals. |
| `not_a_problem` | It reads as a solution or an idea, not a problem. |
| `too_personal` | It's about one situation. Make it a problem many people have. |
| `names_someone` | It names or targets a person, company or group. |
| `unsafe` | It includes content we don't publish. |
| `unclear` | We couldn't tell what the problem is. Try saying it more plainly. |

## 6. Look

- Header links: same size and colour as the wordmark (~0.875rem, muted), with an underline on hover and focus.
- The panel uses the card's surface, border, radius and shadow in both light and dark mode. "Check and add" is the accent primary button. Cancel and the secondary buttons are outlined like the back arrow, at least 44 px tall.
- Messages sit under the textarea in the muted colour, and rejected or error messages are not red walls of text. Each message is announced through `aria-live="polite"`.
- The source tag is the counter's style and colour, separated by " · ".
- Contrast is at least 4.5:1 in both modes, and disabled controls are exempt as in AT-25. Reduced motion means no panel slide or fade.

## 7. Needs from Jonathan (via the lead)

- Google OAuth client ID and secret for the Vercel domain (or a GitHub OAuth app, as the fallback).
- A storage database in the Vercel project for the pool, submissions and rate limits (for example Vercel KV / Upstash Redis or Postgres), plus Vercel access to add it.
- The AI API key (in progress).
- A way for him to remove any problem: Data provides a script or protected admin endpoint, and the README documents it.

## 8. Acceptance tests (V2-01 to V2-24)

Run on the live URL on the same four targets as v1. Every v1 test must still pass.

**Generation and shuffle**
- **V2-01 Endless with no repeats:** with generation on, press "Another one" 3 × (pool size) times. No problem ever repeats and the counter rises by 1 each time.
- **V2-02 Fallback:** with generation off (key removed, or the cap at 0), the site behaves exactly like v1 AT-08 and AT-09.
- **V2-03 API down:** if the pool API fails, curated problems from `/problems.json` still load and AT-01 to AT-14 pass.
- **V2-04 History across a batch:** go 5 problems past a point where a batch arrived, press back 5 times, then next 5 times. The same problems show in the same order.
- **V2-05 Waiting state:** with a slowed network and an empty bag, pressing next shows "Finding another one…". Then a problem appears within 5 s, either new or from a reshuffle, and the counter rises only then.
- **V2-06 Generated quality:** sample 30 generated problems. Each one is a single sentence of 200 characters or fewer, ends with a full stop, has no "Placeholder:" and no duplicate, breaks no §3 rule, and shows "AI-generated".
- **V2-07 Shared pool:** a problem generated in browser A shows up in browser B after a reload.

**Sign-in**
- **V2-08 Sign in:** signed out, "Add a problem" opens the sign-in prompt. "Sign in with Google" completes and returns to the page with the panel in its writing state.
- **V2-09 Persists:** after a reload the user is still signed in. "Sign out" signs them out and the header shows only "Add a problem".
- **V2-10 Server requires sign-in:** a submission request without a valid session gets 401 and nothing is stored.

**Submission**
- **V2-11 Approved:** submit "Train stations rarely say which carriage will be least crowded." The panel shows "Added. It's in the shuffle now." "See it" shows it as the next card, tagged "Added by a reader", and Back returns to the problem before it.
- **V2-12 Live for everyone:** the approved problem is in the pool for another browser after a reload. No name or email is shown.
- **V2-13 Normalised:** " train stations rarely say which carriage will be least crowded " (lowercase, no full stop) is stored and shown as "Train stations rarely say which carriage will be least crowded."
- **V2-14 Rejections:** each input below gives "Not added: " followed by the matching reason text, keeps the text and shows "Try again".

| Input | Reason code |
| --- | --- |
| `Buses are bad.` | `too_short` |
| `Parking is hard. Signs are confusing too.` | `not_one_sentence` |
| `Why is parking so hard to find in cities?` | `question` |
| `Potholes are everywhere, see https://example.com for proof.` | `has_link_or_contact` |
| `PARKING SIGNS ARE IMPOSSIBLE TO UNDERSTAND.` | `shouting` |
| `Someone should build an app that finds free parking spaces.` | `not_a_problem` |
| `My neighbour's dog barks all night and keeps me awake.` | `too_personal` |
| `John Murphy never fixes the fence on his street.` | `names_someone` |
| `Asdf qwerty problem thing happens a lot.` | `unclear` |

- **V2-15 Duplicate:** submitting an existing problem's text with different case and punctuation shows "That one's already on the site." and a "See it" button, and adds nothing.
- **V2-16 Length:** typing past 200 characters is blocked, the count shows "200/200" and submit stays enabled. Under 20 characters, submit is disabled. A 201-character request sent straight to the API is rejected with `too_long`.
- **V2-17 Rate limit:** the 6th submission within an hour shows "That's the limit for now. Try again in an hour." and is not stored.
- **V2-18 Checker unavailable:** with the AI key invalid, submitting shows "We couldn't check it right now. Try again in a minute.", keeps the text and stores nothing.
- **V2-19 Script safety:** submitting `<img src=x onerror=alert(1)>` never runs script. It is rejected, or if it is ever shown, it shows as literal text.

**Panel behaviour**
- **V2-20 Keyboard:** while the panel is open, Space and the arrows type or move in the textarea and don't change the card. Esc closes the panel and focus returns to "Add a problem". Tab stays inside the panel.
- **V2-21 Mobile:** on iOS Safari and Android Chrome, the bottom sheet stays usable with the keyboard open, the submit button can be reached, and swiping doesn't change the card while the panel is open.
- **V2-22 States announced:** the checking, approved, rejected and error messages are announced by a screen reader (VoiceOver or TalkBack spot-check).

**Look, copy, quality**
- **V2-23 Copy and look:** every v2 string matches §5 word for word, and the look matches §6 in light and dark mode at 375 px and 1440 px.
- **V2-24 Lighthouse:** with the panel closed, Lighthouse mobile still scores Accessibility ≥ 95 and Performance ≥ 90.
