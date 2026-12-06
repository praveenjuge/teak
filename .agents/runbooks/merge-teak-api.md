# Merging teak-api into the Core Worker

Last reviewed: 2026-12-06

On Dec 6, 2026 the teak-api Worker's code moved into `apps/core-worker`
(`src/backend`). This is the one-time production cutover, kept for the
record and for a rollback. Run it in a short maintenance window, with a
heads-up to Praveen first. Every deploy here is a manual `wrangler deploy`;
Workers Builds stays paused until the PR is merged.

What moves: the `UserVault` Durable Object namespace (every account's vault),
by a cross-Worker transfer
([docs](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/#transfer-a-durable-object-class-between-workers)),
the `*/15` cron and the `teak-api-sweeps` consumer. What stays: D1
`teak-global`, R2 `teak-vault-backups`, the queue's name, the rate limiter
namespace `6943`. The Core Worker's `migrations` become `exports` on the
first deploy, which can't be undone: a rollback keeps `exports`.

## Before the window

1. Backups, each checked (`vault-backups.md`):
   - A fresh backup of every vault: put a temporary `TEAK_API_ADMIN_TOKEN` on
     teak-api, `POST https://teak-api.praveenjuge.workers.dev/internal/accounts/<id>/backups`
     for each account in D1 `users`, then delete the token. Every answer is
     201 with `rows`.
   - D1: note `bunx wrangler d1 time-travel info teak-global`'s bookmark,
     and export it (`bunx wrangler d1 export teak-global --remote --output <file>`)
     into the private bucket.
   - Praveen's local copy in an encrypted APFS disk image under
     `~/Backups/teak-cutover-2026-12-06/`; he types its password himself.
2. Secrets on `core-worker` (its `secrets.required`). Cloudflare can't read
   teak-api's values back, so Praveen puts each with
   `bunx wrangler secret put <NAME>` in `apps/core-worker`, in a Terminal
   tab: `POLAR_ACCESS_TOKEN`, `POLAR_SERVER`, `POLAR_WEBHOOK_SECRET`,
   `WORKOS_API_KEY`, `POSTHOG_PERSON_DELETION_API_KEY` and the four
   `WORKOS_CONNECT_*_CLIENT_ID`. `FILES_SIGNING_SECRET` is already there.
   Skip `POSTHOG_PROJECT_TOKEN`: it's a plain var on the Core Worker.
3. Pause Workers Builds for `core-worker` and `teak-api`, so a push to
   `main` can't deploy over a step: point each build at a branch that doesn't
   exist (`cf builds workers edit <script tag> --git-repository-branch
   cutover-paused-2026-12-06`; `cf workers scripts search --name <worker>`
   gives the tag).

## The window

Work from two checkouts: `origin/main` (teak-api as it runs) and the PR
branch (the merged Core Worker). Check `bunx wrangler deployments list`
after each deploy.

1. **teak-api lets go of the cron and the queue.** In the `origin/main`
   checkout, set teak-api's `"triggers": { "crons": [] }` and drop
   `queues.consumers`; `bunx wrangler deploy`. Wrangler doesn't remove a
   consumer missing from the config, so also run
   `bunx wrangler queues consumer remove teak-api-sweeps teak-api`. Sweeps
   stop for a few minutes; nothing else changes.
2. **The Core Worker takes over, reading teak-api's vaults.** On the PR
   branch, change `exports.UserVault` to
   `{ "type": "durable-object", "state": "expecting-transfer", "storage": "sqlite", "transfer_from": "teak-api" }`
   and the `USER_VAULT` binding to
   `{ "name": "USER_VAULT", "class_name": "UserVault", "script_name": "teak-api" }`.
   From `apps/core-worker`: `bun run deploy` (D1 migrations, a no-op, then
   deploy). The output shows `Transfer pending`. `/api`, `/mcp`, Save by
   email, Workflows and the sweeps now run here, against the vaults still on
   teak-api. If Wrangler refuses the `script_name` binding next to the
   pending transfer, deploy without `USER_VAULT`: vault calls fail until
   step 4.
3. **teak-api hands the namespace over.** In the `origin/main` checkout, set
   `exports.UserVault` to
   `{ "type": "durable-object", "state": "transferred", "transferred_to": "core-worker" }`
   and its binding to `script_name: "core-worker"`; deploy. The output shows
   `Transferred (committed): UserVault → core-worker`. From here until step
   4 the Core Worker's `script_name: "teak-api"` binding fails.
4. **The Core Worker binds its own vaults.** Deploy the PR branch as
   committed (`exports.UserVault` live, `USER_VAULT` without `script_name`).
5. **Check production** with the [backend](../skills/verify-teak/features/backend.md)
   recipe's Deployed steps: `https://teakvault.com/api/v1/healthz` is 200 with
   `global`, `vault` and `core` ok; sign in at app.teakvault.com and open a
   card; `/v1/me` with an API key; MCP `tools/list`; a Save by email; the next
   quarter-hour's `sweep_runs` row finishes.
6. **Merge the PR, then reconnect Workers Builds** for `core-worker` only:
   branch back to `main`, and deploy command `bun run deploy` (it was
   `npx wrangler deploy`, which skips the D1 migrations). The first build
   deploys the same code.

## How it went on Dec 6

- Backups at 10:30 UTC: 356 vaults (every answer 201), the D1 bookmark
  `000001e9-000000f0-00005139-e42770401e25a02b5666a71e4f2de963`, a JSON
  export of every D1 table at `d1/teak-global-2026-12-06T1030Z.tar.gz` in
  `teak-vault-backups` (`cf` has no D1 export, so it was read table by table),
  and Praveen's encrypted copy.
- Step 1 at 11:34 UTC. Step 2's first try hung: the default Colima VM runs
  amd64 images under qemu, where `bun install` never finishes. The
  `teak-amd64` profile (`colima start teak-amd64`, Rosetta, with
  `/proc/sys/fs/binfmt_misc/qemu-x86_64` set to 0) built the images in
  minutes. Step 2 went live at 11:47; its deploy failed only to attach the
  sweeps consumer, which teak-api still held, and
  `bunx wrangler triggers deploy` attached it after the remove above.
- Step 3 at 11:50:10, step 4 at 11:51:09: vault calls failed for about a
  minute. The 11:45 sweep tick was skipped; the 12:00 tick ran on the Core
  Worker.

## After

- teak-api stays deployed and idle for a week (its tombstone and
  `script_name` binding keep its workers.dev URL answering). Then ask
  Praveen before `bunx wrangler delete teak-api`, and disconnect its build.
- Delete the backup admin token if it's still set, and trash its file.

## Rollback

- **Before step 3:** redeploy teak-api from `origin/main` unchanged (cron and
  consumer back), then the Core Worker from `origin/main` with its
  `migrations` written as `exports` (the three container and gate classes,
  no `UserVault`).
- **After step 3:** the namespace is the Core Worker's. Move it back the same
  way in reverse (`expecting-transfer` on teak-api, a `transferred` tombstone
  on the Core Worker), or fix forward. The backups above restore any one
  vault (`vault-backups.md`).
