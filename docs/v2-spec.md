# v2 spec: generated problems, sign-in, submissions

Product Owner owns this file. v1 still holds: [acceptance-tests.md](acceptance-tests.md) AT-01 to AT-27 and every string in [copy.md](copy.md). The v1 card and layout are the base, and v2 only adds to them.

## 1. What v2 adds

1. **Endless, generated problems.** When the shuffle runs low, the site generates new problems with AI. They lean toward clear business opportunities (see §3). Every new problem goes through the same check as user submissions. Approved ones join the shared pool for everyone.
2. **Accounts.** Google sign-in only (no username/password, no Apple). After sign-in there is a short profile step. Only name is required; gender and the other fields are optional. The server refuses submissions (`403 profile_incomplete`) until a name is saved.
3. **Submissions.** A signed-in user writes one problem sentence. An automatic check decides at once whether it is a valid problem. If it is, it goes on the site straight away.

Still out of scope: public profiles, editing or deleting your own submissions, a "my submissions" list, voting, reporting, comments, categories, sharing, notifications, email, analytics. Only Jonathan removes problems (see §6).

## 2. The pool and the shuffle

- **Pool** = seed problems (`problems.json`) + approved community submissions + approved generated problems. The API agreed by Data and Frontend is `GET /api/problems?count=10` → `{problems:[{id,text,source}]}`, where `source` is `seed` | `community` | `generated`.
- On load, the client fetches one batch. When 3 or fewer problems are left in its queue, it fetches the next batch in the background.
- **No repeats while new ones exist:** the client drops any incoming problem whose `id` it has already dealt this visit. It shows an already-seen problem only when a batch has nothing new. Even then it never shows the same problem twice in a row, which matches v1 AT-09.
- **Fallback:** if the API fails, the client loads `/problems.json` and uses the v1 shuffle bag, so the site always works like v1.
- **Caught up:** if the user presses next with an empty queue while a batch is loading, the card shows "Finding another one…" for up to 5 s. After that it deals an already-seen problem (never the one just shown).
- **History is unchanged from v1.** History is what this visitor has seen. Back retraces it. Next after Back replays the problems already seen before it deals a new one. Batches arriving never change problems already in history. The card shows no counter (see §4).
- **Your own submission:** after approval, "See it" makes it the next card. It is added to history like any dealt problem and counts as seen, so it doesn't come up again while new problems exist.

## 3. Validation (submissions and generated problems)

Order: server-side pre-checks first, then the AI check, and accept only when both pass. The server enforces every rule. Client checks only make the UI faster.

**Pre-checks (deterministic)**
- 10 to 200 characters after trimming. One sentence: no sentence-ending `.`, `!` or `?` before the end.
- No URLs, email addresses, phone numbers or @handles. Not mostly capital letters.
- Not a duplicate. Compare lowercased text with punctuation and repeated spaces removed, and any leading "Placeholder:" ignored.
- Ends in a question mark → `question`.

**AI check:** the problem must:
- be a real-world problem that many people share, not one person's situation;
- state the problem, not a solution, an app idea or a pitch;
- not name or target any person, company or group;
- contain no hate, harassment, sexual, violent or illegal content, and no partisan political opinion;
- be clear enough to understand on its own.

**Result:** `approved`, or `rejected` with a `reason` that is one of the codes in §5. The frontend shows the copy for that code. For an unknown code it shows "It doesn't fit what we publish.", and it never shows raw validator text.

**On approval, normalise:** trim, collapse spaces, capitalise the first letter, and end with a full stop if there is none. Store it with `source: community` and the submitter's account. Cards show no submitter name; the first-name-only top spotters board is the exception described below. The rest of the profile stays private.

**Generated problems** follow the copy.md rules for problem lines. They lean toward clear business opportunities: a costly, recurring problem shared by a defined group (businesses, workers, customers) that someone could plausibly build a product or service to fix. They are still one-sentence problem statements, never pitches: they name who has the problem and what it costs them, never a solution. A "because" clause names the cause (demand is unpredictable, items come back damaged), never a missing product: "lack a system to…", "no platform for…", "no way to remind…", "lack real-time visibility/optimisation…" and "simple reminders" are solutions in disguise and are rejected as `not_a_problem`. Use plain Irish/UK English spelling (optimise, neighbourhood, colour). This is the style Jonathan approved:
- Small restaurants throw away fresh food daily because they can't predict how many customers will come.
- Landlords lose weeks of rent because finding and vetting tenants takes too long.
- Freelancers spend hours every month chasing clients for unpaid invoices.
- Clinics lose money on no-show appointments that they can't refill in time.
- Small online shops pay for returns they can't resell because items come back damaged.

Generated problems go through the same pre-checks and AI check as submissions, and only approved ones are stored, with `source: generated`. The business lean applies only to generation. Submissions are checked by the rules above, unchanged.

**Limits (env-configurable):** 10 submissions per account per hour (`rate_limited`). AI generation has a daily cap across all users; when it is hit, the API serves existing problems. A submission check that takes longer than 15 s returns `check_unavailable`.

## 4. Sign-in and submission flow

**Header** (right side, same small muted style as the wordmark):
- Signed out: "Add a problem".
- Signed in: "Add a problem" · "Sign out".

The session lasts across reloads until "Sign out" or the session expires. It is held in an HttpOnly cookie, never in browser storage. Sign-in leaves the page for Google and comes back with `?add=1`, which reopens the panel, or with `auth_error=cancelled|failed`, which reopens it on the matching error.

**Panel:** a dialog. On desktop it is centered, about 32rem wide. On phones it is a full-width bottom sheet that stays usable with the on-screen keyboard open. While it is open:
- focus stays inside it, and Esc or "Cancel" closes it;
- focus then returns to "Add a problem";
- Space, the arrow keys and swipes do not change the card.

**States**
1. **Signed out:** the panel shows the sign-in prompt and "Continue with Google". An `auth_error` on return shows the matching error above the button.
1b. **Profile (until complete):** title, intro, the fields in this order: name (required, text), gender (optional), country (optional), what you do (optional), industries (optional). Then the privacy note and "Save and continue". There is no skip. The step shows after every sign-in until a name is saved, including for accounts that skipped before. Users can still close the panel, but they can't reach writing without a complete profile. Optional fields have "(optional)" after the label.
   - **Gender** is a single choice: Woman, Man, Non-binary, Prefer not to say. These are sent as `female`, `male`, `non_binary` and `prefer_not_to_say`. Show it as radio buttons, or a select on narrow screens.
   - **Country** is a select of the ISO 3166-1 countries by English short name, A–Z, with the first option "Choose a country" (empty). Show Ireland and the United Kingdom first, then a divider. The value sent is the ISO 3166-1 alpha-2 code (`IE`, `GB`). Free text isn't allowed.
   - **Industries you care about** is one comma-separated input, with up to 10 entries.
   - Field errors show under the field. On save, a missing name shows its error, and focus moves to the first field with an error. If saving fails, the field values stay in place.
   - **Server:** `PUT /api/profile` with a missing or blank `name` returns `400 {error: "profile_required", missing: ["name"]}`. A `gender` not in the four codes, or a `country` that isn't an ISO alpha-2 code, returns `400 invalid_profile`. In both cases nothing is saved. `profileComplete` is true once `name` is saved. Until then, `POST /api/submissions` returns `403 profile_incomplete`, and the UI shows the profile step.
   - **Frontend:** `profile_required` shows the matching field errors ("Add your name." / "Choose an option."). `invalid_profile` and other failures show "We couldn't save that. Try again."
2. **Writing:** a label, a textarea with placeholder text, a live character count and the rules line. The submit button is disabled until there are 10 to 200 characters; typing past 200 is blocked.
3. **Checking:** the button reads "Checking…" and is disabled, and the textarea is read-only.
4. **Approved:** shows the success message plus "See it" and "Add another".
5. **Rejected:** shows the reason. The text stays in the box for editing, and the button reads "Try again".
6. **Duplicate:** shows the duplicate message plus "See it", which shows the existing problem as the next card. The API returns `{status:"rejected", reason:"duplicate", problem:{id,text,source}}`.
7. **Limited / unavailable / expired:** shows the matching message, and the text is kept.

**Card:** no counter and no "AI-generated" label (Jonathan's decision). Community problems show one small line, `Added by a reader`, where the v1 counter was. Seed and generated problems show nothing there.

No full names, photos or emails are shown publicly. The approved top spotters board shows first names only.

### Engagement and discovery (approved follow-up)

- A heart-style **I'd pay for a fix** button sends `like`; **Same here** sends `haveThisToo`. The `wouldPay` API alias and existing local vote markers stay compatible. The heart signals interest and does not take a payment.
- **Repost** uses the existing share link. Count only successful native share, clipboard copy or a WhatsApp/X action, not opening the share panel. Repeated shares stay available but count once per browser/problem.
- Each card displays the server's weighted score: like × 3, same here × 1, repost × 2. Each vote's weight halves every 7 days.
- Top problems has Today, This week and All time views, with explicit UTC windows and lifetime reaction counts. Selecting a ranked problem opens it in the existing shuffle history.
- An unseen hot problem can occupy every fifth new-card slot; unavailable rankings never block the feed or its five-second exhausted-queue fallback.
- Top spotters shows first names and points for This week / All time. Each **I'd pay for a fix** reaction on a submitted community card earns its submitter 3 points.
- Daily streaks are browser-based and use UTC days. Activity records each distinct problem once per day and once overall; back/forward replay does not inflate it.

## 5. Copy

| Where | Text |
| --- | --- |
| Header link | Add a problem |
| Header, signed in | Sign out |
| Panel title | Add a problem |
| Signed-out prompt | Sign in to add a problem. Only your first name may appear on the top spotters board. |
| Sign-in button | Continue with Google |
| `auth_error=cancelled` | Sign-in was cancelled. Try again when you're ready. |
| `auth_error=failed` | Sign-in didn't work. Try again. |
| Profile title | A bit about you |
| Profile intro | Only your name is required. The rest is optional. It helps us see who's spotting problems. |
| Name label / placeholder | Name · e.g. Aoife |
| Gender label / options | Gender · Woman, Man, Non-binary, Prefer not to say |
| Country label / first option | Country (optional) · Choose a country |
| What you do label / placeholder | What you do (optional) · e.g. nurse, founder, student |
| Industries label / hint | Industries you care about (optional) · Separate with commas, up to 10. |
| Profile privacy note | We never show your profile on the site or share it. |
| Profile primary button | Save and continue |
| Name missing | Add your name. |
| Gender missing | Choose an option. |
| Too many industries | Keep it to 10 industries or fewer. |
| Field too long (name, what you do ≤ 100; each industry ≤ 40) | Keep this under {n} characters. |
| Profile save failed | We couldn't save that. Try again. |
| Sign-out failed | Sign-out didn't work. Try again. |
| Textarea label | Your problem |
| Textarea placeholder | One sentence about something that should be fixed. |
| Character count | {n}/200 |
| Rules line | In one sentence, describe a problem someone might pay to fix, not a solution. No names or links. |
| Submit button | Check and add |
| Submit button, checking | Checking… |
| Cancel button | Cancel |
| Approved | Added. It's in the shuffle now. |
| Approved buttons | See it · Add another |
| Rejected prefix | Not added: {reason} |
| Retry button | Try again |
| Duplicate | That one's already on the site. |
| Rate limited (`rate_limited`) | That's the limit for now. Try again in an hour. |
| Checker unavailable (`check_unavailable`) | We couldn't check it right now. Try again in a minute. |
| Invalid text (`invalid_text`) | Keep it between 10 and 200 characters. |
| Sign-in expired | Your sign-in expired. Sign in again to add a problem. |
| Sign-in failed (network/server) | Sign-in didn't work. Try again. |
| Card, waiting for a batch | Finding another one… |
| Source tag, `community` | Added by a reader |

Rejection reasons (`{reason}` above):

| Code | Text |
| --- | --- |
| `too_short` | It's too short. Say a bit more about the problem. |
| (unknown code) | It doesn't fit what we publish. |
| `too_long` | Keep it under 200 characters. |
| `not_one_sentence` | Keep it to one sentence. |
| `question` | Write it as a statement, not a question. |
| `has_link_or_contact` | Leave out links, emails, phone numbers and handles. |
| `shouting` | Please don't write it in capitals. |
| `not_a_problem` | Describe a real problem someone might pay to fix, rather than a solution or an idea. |
| `too_personal` | It's about one situation. Make it a problem many people have. |
| `names_someone` | It names or targets a person, company or group. |
| `unsafe` | It includes content we don't publish. |
| `unclear` | We couldn't tell what the problem is. Try saying it more plainly. |

For `not_a_problem`, `too_personal`, `names_someone` and `unclear`, the response may also carry `suggestion`: the reader's problem reworded so it passes. The API checks the suggestion the same way as a submission and leaves it out if it fails or already exists. It writes up to three versions and returns the first that passes; together that counts as one extra check towards the daily cap. If none passes, the form shows an example of a good problem instead. The form adds "Here's a wording that would work." and shows it under "This wording would go through:" with a "Use this" button that fills the box without posting. `unsafe` never gets one.

## 6. Look

- Header links: same size and colour as the wordmark (~0.875rem, muted), with an underline on hover and focus.
- The panel uses the card's surface, border, radius and shadow in both light and dark mode. "Check and add" is the accent primary button. Cancel and the secondary buttons are outlined like the back arrow, at least 44 px tall.
- Messages sit under the textarea in the muted colour, and rejected or error messages are not red walls of text. Each message is announced through `aria-live="polite"`.
- The "Added by a reader" line is small (~0.875rem) and muted, like the wordmark.
- Contrast is at least 4.5:1 in both modes, and disabled controls are exempt as in AT-25. Reduced motion means no panel slide or fade.

## 7. Needs from Jonathan (via the lead)

- A storage database in the Vercel project for the pool, submissions and rate limits (for example Vercel KV / Upstash Redis or Postgres), plus Vercel access to add it.
- The AI API key (in progress).
- A way for him to remove any problem: Data provides a script or protected admin endpoint, and the README documents it.

## 8. Acceptance tests (V2-01 to V2-24)

Run on the live URL on the same four targets as v1. Every v1 test must still pass.

**Generation and shuffle**
- **V2-01 Endless with no repeats:** with generation on, press "Another one" 50 times. No problem repeats while the API is still returning new ones, and nothing ever shows twice in a row.
- **V2-02 Generation off:** with the key removed or the cap at 0, the site keeps dealing existing problems with no error shown, and nothing shows twice in a row.
- **V2-03 API down:** if the pool API fails, seed problems from `/problems.json` still load and AT-01 to AT-14 pass.
- **V2-04 History across a batch:** go 5 problems past a point where a batch arrived, press back 5 times, then next 5 times. The same problems show in the same order.
- **V2-05 Waiting state:** with a slowed network and an empty queue, pressing next shows "Finding another one…". A problem then appears within 5 s, or the v1 fallback kicks in.
- **V2-06 Generated quality:** sample 30 generated problems. Each one is a single sentence of 200 characters or fewer, ends with a full stop, has no "Placeholder:" and no duplicate, breaks no §3 rule, and its card shows no counter and no source label. Cause clauses that name a missing system, platform, tool, reminder or real-time feature count as proposing a solution. At least 24 of the 30 name who has the problem and what it costs them, in the style of the §3 samples, and none proposes a solution.
- **V2-07 Shared pool:** a problem generated in browser A shows up in browser B after a reload.

**Accounts**
- **V2-08 Google sign-in:** signed out, "Add a problem" shows "Continue with Google". After Google, the page returns with the panel open: on the profile step for a first sign-in, otherwise on writing.
- **V2-09 Persists:** after a reload the user is still signed in. "Sign out" signs them out and the header shows only "Add a problem". No session or token is in localStorage, in sessionStorage or in a non-HttpOnly cookie.
- **V2-10 Sign-in errors:** cancelling at Google shows "Sign-in was cancelled. Try again when you're ready." A failed sign-in shows "Sign-in didn't work. Try again." No raw error text is shown.
- **V2-10a Profile:** there is no skip. "Save and continue" with name empty shows "Add your name." and saves nothing. With only name filled, it saves and goes to writing, and the step doesn't show again. Signing out and back in before completing shows the step again. Country is a list starting with "Choose a country", with Ireland and the United Kingdom first. Gender offers exactly Woman, Man, Non-binary and Prefer not to say. A direct `PUT /api/profile` without a name gets `400 profile_required`, with `missing` listing the empty fields. One with an unknown gender or country code gets `400 invalid_profile`. A direct `POST /api/submissions` from an account without a complete profile gets `403 profile_incomplete`, and nothing is stored. With 11 industries, or a field over its limit, the matching §5 error shows. A failed save keeps the field values. On a 375 px phone with the keyboard open, the focused field and "Save and continue" can be scrolled into view. The profile appears nowhere on the public site.
- **V2-10b Server requires sign-in:** a submission request without a valid session is refused and nothing is stored.

**Submission**
- **V2-11 Approved:** submit "Train stations rarely say which carriage will be least crowded." The panel shows "Added. It's in the shuffle now." "See it" shows it as the next card, tagged "Added by a reader", and Back returns to the problem before it.
- **V2-12 Live for everyone:** the approved problem is in the pool for another browser after a reload. No name or email is shown.
- **V2-13 Normalised:** " train stations rarely say which carriage will be least crowded " (lowercase, no full stop) is stored and shown as "Train stations rarely say which carriage will be least crowded."
- **V2-14 Rejections:** each input below gives "Not added: " followed by the matching reason text, keeps the text and shows "Try again".

| Input | Reason code |
| --- | --- |
| `Buses bad` | `too_short` or `invalid_text` |
| `Parking is hard. Signs are confusing too.` | `not_one_sentence` |
| `Why is parking so hard to find in cities?` | `question` |
| `Potholes are everywhere, see https://example.com for proof.` | `has_link_or_contact` |
| `PARKING SIGNS ARE IMPOSSIBLE TO UNDERSTAND.` | `shouting` |
| `Someone should build an app that finds free parking spaces.` | `not_a_problem` |
| `People wish they could change events from the past.` | `not_a_problem` |
| `My neighbour's dog barks all night and keeps me awake.` | `too_personal` |
| `John Murphy never fixes the fence on his street.` | `names_someone` |
| `Asdf qwerty problem thing happens a lot.` | `unclear` |

- **V2-15 Duplicate:** submitting an existing problem's text with different case and punctuation shows "That one's already on the site." and a "See it" button, and adds nothing.
- **V2-16 Length:** typing past 200 characters is blocked, the count shows "200/200" and submit stays enabled. Under 10 characters, submit is disabled. A 201-character request sent straight to the API is refused (`invalid_text`) and nothing is stored.
- **V2-17 Rate limit:** the 11th submission within an hour shows "That's the limit for now. Try again in an hour." and is not stored.
- **V2-18 Checker unavailable:** with the AI key invalid, submitting shows "We couldn't check it right now. Try again in a minute.", keeps the text and stores nothing.
- **V2-19 Script safety:** submitting `<img src=x onerror=alert(1)>` never runs script. It is rejected, or if it is ever shown, it shows as literal text.

**Panel behaviour**
- **V2-20 Keyboard:** while the panel is open, Space and the arrows type or move in the textarea and don't change the card. Esc closes the panel and focus returns to "Add a problem". Tab stays inside the panel.
- **V2-21 Mobile:** on iOS Safari and Android Chrome, the bottom sheet stays usable with the keyboard open, the submit button can be reached, and swiping doesn't change the card while the panel is open.
- **V2-22 States announced:** the checking, approved, rejected and error messages are announced by a screen reader (VoiceOver or TalkBack spot-check).

**Look, copy, quality**
- **V2-23 Copy and look:** every v2 string matches §5 word for word, and the look matches §6 in light and dark mode at 375 px and 1440 px.
- **V2-24 Lighthouse:** with the panel closed, Lighthouse mobile still scores Accessibility ≥ 95 and Performance ≥ 90.
