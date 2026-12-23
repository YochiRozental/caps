<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Branch and deploy workflow

- `staging` -> Render `caps-staging`; `main` -> Render `caps` (Production). Auto-Deploy is off in both.
- Never deploy or restart `caps-ivr` while a phone call is active: call state is in memory (procedure in DEPLOY.md).
- Phone line: Render `caps-ivr` (`hakapsula-ivr`) is a test-environment service on `staging` (staging DB only). Moving it to `main` is part of the Production launch and needs separate approval.
- Develop in feature branches. Merge to `staging` only what is ready for testing, then deploy with "Deploy latest commit" or `trigger_deploy`.
- Merge to `main` (and deploy Production) only what was approved on Staging. Never merge unapproved work together with approved work; merge the approved feature branch, not `staging`, when `staging` holds unapproved work.
- Before every deploy, verify the remote branch holds only the changes meant for that environment.
- Deploying a specific commit is for exceptional cases only (e.g. rollback). No force push, no history rewriting.
- Details: DEPLOY.md (section "נוהל ענפים ופריסה קבוע").
- Cron: `caps-payment-recovery` -> `staging`, `caps-production-payment-recovery` -> `main`; Auto-Deploy off on both. Redeploy a cron only when its code/build changes (`scripts/cron-payment-recovery.mjs` and its imports, `package*.json`, command/schedule): Staging cron after merging to `staging`, Production cron only after approval and merge to `main`. Never touch env vars, `CRON_SECRET`, target URLs or schedules as part of a branch change.
