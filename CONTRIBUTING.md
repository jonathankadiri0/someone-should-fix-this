# Contributing to Someone Should Fix This

Thanks for wanting to help. Every kind of contribution counts: code, design,
copy, bug reports, or simply new problems for the feed.

## Ways to help

- **Add a problem.** Submit one on [someoneshouldfix.com](https://someoneshouldfix.com),
  or open a PR that adds a line to `content/problems.txt` (see "Add or update
  problems" in the [README](README.md)). Good problems are specific: who has
  the problem, what it costs them, and why it isn't solved yet.
- **Pick up an issue.** Issues labelled `good first issue` are small and
  self-contained. Comment on one to claim it so no one else duplicates the work.
- **Report a bug.** Open an issue with what you did, what you expected, what
  happened, and your device and browser. The site is phone-first, so mobile bugs
  matter most.
- **Suggest an idea.** Open an issue before building anything big, so we can
  agree on the approach first.

## Getting set up

The frontend is plain HTML, CSS and JavaScript, with no build step.

```sh
git clone https://github.com/<your-username>/someone-should-fix-this
cd someone-should-fix-this
python3 -m http.server   # or: npx serve .
```

Open <http://localhost:8000>. Most UI work (the deck, cards, themes, tab
bar) needs nothing else. The `/api` functions need environment variables
(listed in the README). You don't need production keys: without
`ANTHROPIC_API_KEY` the site serves stored and seed problems, and the API tests
stub Anthropic. See "Test the API locally" in the README.

## Making a pull request

1. Fork the repo and create a branch from `main` (for example `fix/swipe-jank`).
2. Keep each PR focused on one change. Small PRs get reviewed faster.
3. Check your change on a phone-sized screen, in both light and dark mode.
4. If you touched `/api` or anything under `qa/`, run the relevant tests.
5. Open the PR with a short description and, for UI changes, a screenshot or
   screen recording.

## Design guidelines

- **Phone first.** Design for a phone screen first, then check that it works on larger ones.
- **Brand colours.** Stick to the purple shades and white; don't add a different colour per problem.
- **Light and dark.** Every screen needs to work in both.
- **Keep it simple.** The site is meant to be fast and fun to swipe through, so avoid adding steps.

## Security

Never commit keys, tokens or `.env` files. If you find a security problem,
please don't open a public issue. Contact the maintainer privately through
[GitHub](https://github.com/jonathankadiri0) instead.

## Code of conduct

Be kind and constructive. Critique ideas, not people.

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
