# Coffeed project instructions

## Start and resume

Read the local `STATUS.md` if present before working, especially after a model switch or a condensed conversation. Follow the latest user request first. Check the relevant files before relying on a summary. Do not restart older completed tasks just because they appear in a transcript.

The lead Droid keeps STATUS.md short and current. After a meaningful milestone or before handing off, replace stale items with the date, active goal, verified results, remaining uncertainties, next action and approvals needed. Distinguish local tests from live behavior. Never record secrets, private photos or household data.

## Product and boundaries

- Coffeed is a mobile-first shared espresso journal for two people. Keep adding a coffee simple: a photo alone is enough. No per-bag Muse action should be required after household opt-in.
- A coffee can have multiple physical purchases. Keep roast dates, weights and source photos tied to their own bag. A reused shelf cover is not evidence about a new bag.
- Keep Add coffee photo-first, with optional details collapsed. Start journal details closed, with coffee facts, roaster information and grind suggestions independently accessible. Keep Muse labels settings accessible.
- Submit printed details before processing the optional shelf image. Use the same claim and retained original for the separate shelf JPEG within 30 minutes of label submission. Never delay or undo details because a photo fails.
- Treat live records as real household data. The test reset is complete; never repeat it as setup or validation.
- With automatic sharing enabled, fill only empty label fields from Muse without review. Keep manual review for manual mode. Normalize uppercase printed text locally, not through another model call. Never overwrite existing details, photos, personal notes, grinder settings or brews with connector data. Follow [the coffee-bag skill](skills/coffee-bag/SKILL.md).
- Get explicit approval before deploying, editing live records, sharing any photo externally, connecting an external service or scheduling recurring work. Never expose household credentials or connector keys in chat, files, commands or logs. Keep private photos out of source and builds.

## Local work

- See [README.md](README.md) for setup. Node 24+. `npm start` builds and runs the local preview on port 4173. Never enable `LOCAL_PREVIEW` on a hosted Worker. Use isolated storage and synthetic fixtures for write tests.
- Edit `public/`, not generated `dist/`. `worker.js` handles the Cloudflare Worker and SQLite Durable Object. Label integration: `labels.js`, `label-api.js`, `public/labels.js` and `public/label-fields.js`.
- For app changes run `npm test` (build and Node tests). For UI changes exercise the actual flow at phone widths, including cancellation and reload. Distinguish viewport simulation from a physical device.

## Delegation

The lead owns planning, decisions, integration, final verification and STATUS.md. Delegate only when it saves effort. Give each helper a narrow goal, relevant files, permitted edits, constraints and a check to run. Prefer a lower-cost model when configured; don't assume a helper is cheaper. Helpers return a short summary of evidence, changed files and blockers. Avoid overlapping edits, repeated investigations and large logs. No helper may deploy or access live data.
