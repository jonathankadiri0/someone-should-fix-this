# Someone Should Fix This

A static site for finding real-world problems worth solving.

## Run locally

From the repository root, run `python3 -m http.server` and open
<http://localhost:8000>. Or run `npx serve .` and open the URL it prints.

## Add or update problems

1. Edit `content/problems.txt` with one problem statement per line.
2. From the repository root, run `node scripts/build-problems.js` to regenerate
   `problems.json`. The script trims whitespace and removes blank and duplicate lines.
3. Commit both `content/problems.txt` and `problems.json`. Push your branch and
   open a pull request to `main`; merging it puts the update on `main`.

## Redeploy

The Vercel project automatically deploys changes to its production branch,
`main`. There is no build step on Vercel; it serves the committed static files,
including `problems.json`.

For a manual production deploy, check out the latest `main`, make sure the
Vercel CLI is signed in and the working directory is linked to the right
project, then run `vercel --prod` from the repository root.
