# Vault backups and restores

Last reviewed: 2026-12-06

Each account's cards, tags, folders and settings live in its vault, one SQLite
Durable Object on teak-api (`apps/api-worker/src/vault/userVault.ts`). There
are two ways to get a vault back, and both restore only that one account:

- **Point-in-time recovery (PITR).** Built into SQLite Durable Objects: any
  second in the last 30 days. Nothing has to run for it; it is always on.
- **The nightly backup.** At 01:00 UTC the sweep runs `backupVault` in every
  vault with at least one card (`src/vault/backup.ts`). The vault writes all its
  rows as gzipped NDJSON to the private R2 bucket `teak-vault-backups`, at
  `vaults/<teakUserId>/<time>-<random>.ndjson.gz`. A lifecycle rule deletes
  each one after 30 days, and account deletion deletes the account's backups in
  its `accountData` stage (it waits for an upload under way, and no backup
  starts once a deletion has). A store that fails is tried twice more; a
  backup past 64 MiB compressed fails loudly as `[backup] failed`. This is the
  copy that lives outside the Durable Object.

Neither covers D1 `teak-global` (owners, API keys, billing, routing), which
has D1 Time Travel (30 days), or the files in `teak-files-prod`, which aren't
versioned. Vectorize is rebuilt from the vault's embedding ledger.

## Check that the nightly backup runs

Run these from `apps/api-worker` with Wrangler's login, or with `cf`.

1. The sweep ran and counted every account. The newest `backupVault` run
   should have `finished_at` set and `failed` at 0:

   ```bash
   bunx wrangler d1 execute teak-global --remote --command "SELECT started_at, enqueued, done, failed, finished_at FROM sweep_runs WHERE tasks LIKE '%backupVault%' ORDER BY started_at DESC LIMIT 3"
   ```

   An account with no cards counts as done without a file. A failed account is
   logged as `[backup] failed` in teak-api's logs.

2. Files are landing. List some of the bucket's objects (Wrangler has no
   list command):

   ```bash
   cf r2 objects list --bucket-name teak-vault-backups --prefix vaults/ --per-page 20
   ```

   Don't download a backup to your machine: it is a person's whole library.

3. The lifecycle rule is in place (one rule, prefix `vaults/`, 30 days):

   ```bash
   bunx wrangler r2 bucket lifecycle list teak-vault-backups
   ```

## Restore one account

A restore replaces that account's whole vault. Only restore with Praveen's OK,
for the account that asked or that an incident hit, and tell him what you
will restore to.

1. Put an admin token on the deployed teak-api, as in `account-moves.md` step 1
   (a random value in a file outside the repository):

   ```bash
   cf workers secrets update TEAK_API_ADMIN_TOKEN --worker teak-api --type secret_text --text "$(cat <file>)"
   ```

   Then set `ORIGIN=https://teak-api.praveenjuge.workers.dev` and
   `AUTH="Authorization: Bearer $(cat <file>)"` in your shell.

2. Restore it one of two ways.

   **To a time in the last 30 days (PITR).** `at` is an ISO time or ms:

   ```bash
   curl -sS -X POST "$ORIGIN/internal/accounts/<teakUserId>/restore" -H "$AUTH" -H "Content-Type: application/json" -d '{"at":"2026-12-06T09:30:00Z"}'
   ```

   It answers `bookmark` (where it went), `undo` and `embeddings` (below). The
   vault restarts, and its next request sees the old state. A time outside the
   last 30 days answers 400. A 500 saying the vault didn't restart into the
   restore means it hasn't happened yet but is still set for the vault's next
   start: send the same request again to apply it now.

   **From a nightly backup.** List them, then restore one by its key:

   ```bash
   curl -sS "$ORIGIN/internal/accounts/<teakUserId>/backups" -H "$AUTH"
   curl -sS -X POST "$ORIGIN/internal/accounts/<teakUserId>/backups/restore" -H "$AUTH" -H "Content-Type: application/json" -d '{"key":"vaults/<teakUserId>/<time>.ndjson.gz"}'
   ```

   It answers the rows it put back per table, any table or column the vault no
   longer has (`skippedTables`, `droppedColumns`), `embeddings` and `undo`. A
   backup it won't use answers 409 `REFUSED` with the reason: another
   account's, missing, cut short, or taken by a newer teak-api than the one
   deployed. A 500 is the bucket failing; try again.

   Both ways refuse (409) an account that is deleted or being deleted. Both
   keep search by meaning right: every restored card embeds again
   (`embeddings.reembed`), and the vectors of cards the restore took away are
   queued for deletion (`embeddings.vectorsToDelete`).

   Before a risky operation on an account, take a backup on demand:
   `curl -sS -X POST "$ORIGIN/internal/accounts/<teakUserId>/backups" -H "$AUTH"`.

3. Check the account. Its cards (`/v1/cards` with a key, or the web app if it
   is yours) should match what you restored to.

4. To undo either restore, send the `undo` bookmark back:

   ```bash
   curl -sS -X POST "$ORIGIN/internal/accounts/<teakUserId>/restore" -H "$AUTH" -H "Content-Type: application/json" -d '{"bookmark":"<undo>"}'
   ```

5. Delete the token, and trash its file:

   ```bash
   cf workers secrets delete TEAK_API_ADMIN_TOKEN --worker teak-api --force
   ```

## What a restore doesn't change

- The vault's own bookkeeping (`vault_meta`: its owner, whether it serves the
  account, a deletion under way) stays as it is live for a backup restore.
  PITR brings the whole vault back, bookkeeping included.
- The vault's outbox comes back as it was, so background work that was waiting
  then runs again (a card's processing, an object's deletion). Cards that were
  mid-processing may process twice.
- Files the restored cards point at must still be in R2. A card deleted for
  good since the restore point has lost its file, so it comes back without
  one.
- D1 rows aren't touched. An API key made after the restore point stays in
  D1. Folders are vault rows, so a folder made since then goes with the
  restore, like the cards.

## Local proof

The local stack binds a local `teak-vault-backups` (Miniflare), so the
backup routes work there with the local admin token (`scripts/lib/teak-api-local.ts`).
PITR doesn't run locally: `bookmark` answers a placeholder (all zeros) and
`restore` changes nothing there. To run the nightly sweep at its own time,
send a 01:00 UTC tick to the local Worker:

```bash
curl -sS -X POST "http://127.0.0.1:<teak-api port>/cdn-cgi/local/explorer/api/local/scheduled?worker=teak-api-local" -H "Content-Type: application/json" --data '{"cron":"*/15 * * * *","scheduled_time":1796605205000}'
```
