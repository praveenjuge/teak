# Vault backups and restores

Last reviewed: 2026-12-06

Each account's data lives in its vault, one SQLite Durable Object on the Core
Worker (`apps/core-worker/src/backend/vault/userVault.ts`). Two ways get one account's vault
back:

- **Point-in-time recovery (PITR)**: any second in the last 30 days, always on.
- **Nightly backup**: at 01:00 UTC the sweep runs `backupVault` in every vault
  with a card (`apps/core-worker/src/backend/vault/backup.ts`), writing gzipped NDJSON
  to the private R2 bucket `teak-vault-backups` at
  `vaults/<teakUserId>/<time>-<random>.ndjson.gz`. A lifecycle rule deletes
  each after 30 days; account deletion deletes the account's backups. A failed
  store retries twice; over 64 MiB compressed logs `[backup] failed`.

Neither covers D1 `teak-global` (owners, API keys, billing; it has D1 Time
Travel, 30 days) or the unversioned files in `teak-files-prod`. Vectorize is
rebuilt from the vault's embedding ledger.

## Check that the nightly backup runs

Run these from `apps/core-worker` with Wrangler's login, or with `cf`.

1. The newest `backupVault` run has `finished_at` set and `failed` at 0:

   ```bash
   bunx wrangler d1 execute teak-global --remote --command "SELECT started_at, enqueued, done, failed, finished_at FROM sweep_runs WHERE tasks LIKE '%backupVault%' ORDER BY started_at DESC LIMIT 3"
   ```

   An account with no cards counts as done without a file.

2. Files are landing (Wrangler has no list command):

   ```bash
   cf r2 objects list --bucket-name teak-vault-backups --prefix vaults/ --per-page 20
   ```

   Never download a backup: it is a person's whole library.

3. One lifecycle rule, prefix `vaults/`, 30 days:

   ```bash
   bunx wrangler r2 bucket lifecycle list teak-vault-backups
   ```

## Restore one account

A restore replaces the account's whole vault. Only restore with Praveen's OK,
and tell him what you will restore to.

1. Put an admin token (a random value in a file outside the repository) on
   the Core Worker:

   ```bash
   cf workers secrets update TEAK_API_ADMIN_TOKEN --worker core-worker --type secret_text --text "$(cat <file>)"
   ```

   Then set `ORIGIN=https://teakvault.com/api` and
   `AUTH="Authorization: Bearer $(cat <file>)"` in your shell.

2. Restore it one of two ways.

   **To a time in the last 30 days (PITR).** `at` is an ISO time or ms:

   ```bash
   curl -sS -X POST "$ORIGIN/internal/accounts/<teakUserId>/restore" -H "$AUTH" -H "Content-Type: application/json" -d '{"at":"2026-12-06T09:30:00Z"}'
   ```

   It answers `bookmark`, `undo` and `embeddings`; the vault restarts into the
   old state. A time outside 30 days answers 400. A 500 saying the vault
   didn't restart means the restore is still set for its next start: send the
   same request again.

   **From a nightly backup.** List them, then restore one by its key:

   ```bash
   curl -sS "$ORIGIN/internal/accounts/<teakUserId>/backups" -H "$AUTH"
   curl -sS -X POST "$ORIGIN/internal/accounts/<teakUserId>/backups/restore" -H "$AUTH" -H "Content-Type: application/json" -d '{"key":"vaults/<teakUserId>/<time>.ndjson.gz"}'
   ```

   It answers rows per table, `skippedTables`, `droppedColumns`, `embeddings`
   and `undo`. 409 `REFUSED` names why it won't use a backup (another
   account's, missing, cut short, or from a newer backend). A 500 is the
   bucket failing; retry.

   Both refuse (409) an account being deleted. Both re-embed every restored
   card (`embeddings.reembed`) and queue removed cards' vectors for deletion
   (`embeddings.vectorsToDelete`).

   Before a risky operation on an account, take a backup:
   `curl -sS -X POST "$ORIGIN/internal/accounts/<teakUserId>/backups" -H "$AUTH"`.

3. Check the account's cards (`/v1/cards`) match the restore point.

4. To undo either restore, send the `undo` bookmark back:

   ```bash
   curl -sS -X POST "$ORIGIN/internal/accounts/<teakUserId>/restore" -H "$AUTH" -H "Content-Type: application/json" -d '{"bookmark":"<undo>"}'
   ```

5. Delete the token, and trash its file:

   ```bash
   cf workers secrets delete TEAK_API_ADMIN_TOKEN --worker core-worker --force
   ```

## What a restore doesn't change

- A backup restore keeps the live `vault_meta` (owner, deletion state); PITR
  restores it too.
- The outbox comes back as it was, so waiting background work runs again;
  cards mid-processing may process twice.
- A card deleted for good since the restore point comes back without its file.
- D1 rows (API keys) aren't touched; folders are vault rows and restore with
  the cards.

## Local proof

The local stack binds a local `teak-vault-backups`, so the backup routes work
with the local admin token (`scripts/lib/local-backend.ts`). PITR doesn't run
locally (an all-zero `bookmark`, a no-op `restore`). To run the nightly
sweep, send a 01:00 UTC tick:

```bash
curl -sS -X POST "http://127.0.0.1:<Core Worker port>/cdn-cgi/local/explorer/api/local/scheduled?worker=teak-backend-local" -H "Content-Type: application/json" --data '{"cron":"*/15 * * * *","scheduled_time":1796605205000}'
```
