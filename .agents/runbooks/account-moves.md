# Moving accounts and watching Convex

Last reviewed: 2026-12-05

Phase 15 moves the accounts that can move from Convex to teak-api in one run
(Dec 2026). Convex stays up for the rest. Nothing moves accounts on a schedule:
every later move is run by hand, with Praveen's OK, as below. How a move
works is in `architecture.mdx` ("Routing table and moves").

## Who can move

An account can move once nothing it uses still calls Convex directly:

- It never used the Apple or Android apps, or its most recently used app is
  1.0.99 or later. PostHog shows the app versions a person used (`$app_version`
  on `posthog-ios` and `posthog-android` events); WorkOS sessions' user agents
  show the rest.
- It's live: not deleted, not being deleted, and its D1 `accounts` row says
  `convex`.

Accounts on an older app stay on Convex. Since phase 15 those apps show
"Update Teak" anyway (`OLD_BUILDS_MUST_UPDATE`, `.agents/guides/environment.md`),
so once the person updates, the account can move.

## Moving one account or a batch

1. Put an admin token on the deployed teak-api. Write a random value to a file
   in a scratch folder outside the repository, then from `apps/api-worker`:

   ```bash
   cf workers secrets update TEAK_API_ADMIN_TOKEN --worker teak-api --type secret_text --text "$(cat <file>)"
   ```

   It takes effect within a few seconds; `status <teakUserId>` (step 2)
   answers once it has.

2. Move one account, from the repository root, with the same value in
   `TEAK_API_ADMIN_TOKEN`:

   ```bash
   bun scripts/dev/move-account.ts move <teakUserId> --origin https://teak-api.praveenjuge.workers.dev
   ```

   It prints each step and exits 1 when the move fails or rolls back. A move
   takes about two minutes, most of it two 20-second settles.
   `status <teakUserId>` prints the account's row and its moves. A rerun of a
   failed move starts over, or finishes one that failed after its commit.

3. For a batch, put one Teak user ID per line in a file, fewest cards first,
   and move them one at a time, stopping at the first failure:

   ```bash
   while read -r id; do bun scripts/dev/move-account.ts move "$id" --origin https://teak-api.praveenjuge.workers.dev || break; done < <ids-file>
   ```

   Read the failed account's steps (`status`, or D1 `account_move_steps`)
   before going on.

4. Delete the token, and check `status <teakUserId>` is refused again:

   ```bash
   cf workers secrets delete TEAK_API_ADMIN_TOKEN --worker teak-api --force
   ```

   Then trash the token file. Without `--force` the delete stops without
   asking and keeps the secret.

D1 `account_moves` and `account_move_steps` in `teak-global` keep every
move's outcome and steps.

## Watching Convex

Convex stays up after the move, and we watch it with one rough daily count
from the totals Convex already keeps. Nothing new runs or streams for this.

From `packages/convex`, naming production by its deployment (a worktree's
`.env.local` may point `--prod` at another project):

```bash
bunx convex deployment usage --deployment uncommon-ladybug-882 --json | jq '{calls: .metrics.functionCalls.usage, databaseIoGb: .metrics.databaseIoGb.usage}'
```

`current_day` is the UTC day so far (Convex's usage windows are UTC) and
`current_month` the month so far. Read it once a day, at about the same
time, and note `current_month` each time: the difference from the last
reading is the last day's calls and database I/O.

- **Function calls** counts every query, mutation, action and HTTP call,
  including Convex's own crons and scheduled work.
- **Database I/O** is the data read and written, together, in GB. It's the
  closest thing to a read and write count that Convex exposes.

Before the phase 15 move, production ran about 14,000 calls and 0.17 GB of
database I/O a day (Dec 1–4, 2026). Both should fall as accounts move.

What this can't show:

- Which accounts still call Convex, or how many. Nothing here names or
  counts accounts.
- Whether a moved account reaches Convex. Convex refuses it with "Update
  Teak", but nothing alerts on it.
- Which functions the calls go to, or reads apart from writes.
- Anything within the day: a spike and its cause only show as a bigger
  total.

For any of these, read the production logs (`bunx convex logs --prod`) or
Convex's Logs page while it happens; they aren't kept or counted.
