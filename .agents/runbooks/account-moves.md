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
   cf workers secrets update TEAK_API_ADMIN_TOKEN --worker teak-api --body @<file>
   ```

2. Move one account, from the repository root, with the same value in
   `TEAK_API_ADMIN_TOKEN`:

   ```bash
   bun scripts/dev/move-account.ts move <teakUserId> --origin https://teak-api.praveenjuge.workers.dev
   ```

   It prints each step and exits 1 when the move fails or rolls back.
   `status <teakUserId>` prints the account's row and its moves. A rerun of a
   failed move starts over, or finishes one that failed after its commit.

3. For a batch, put one Teak user ID per line in a file, fewest cards first,
   and move them one at a time, stopping at the first failure:

   ```bash
   while read -r id; do bun scripts/dev/move-account.ts move "$id" --origin https://teak-api.praveenjuge.workers.dev || break; done < <ids-file>
   ```

   Read the failed account's steps (`status`, or D1 `account_move_steps`)
   before going on.

4. Delete the token, and check `/internal` answers 404 again:

   ```bash
   cf workers secrets delete TEAK_API_ADMIN_TOKEN --worker teak-api --force
   ```

   Then trash the token file. Without `--force` the delete stops without
   asking and keeps the secret.

D1 `account_moves` and `account_move_steps` in `teak-global` keep every
move's outcome and steps.

## Watching Convex

Convex logs one line per call it resolves an owner for:
`convex_owner_call {"account":"s_…","moved":false,"verification":"session"}`
(`logOwnerCall` in `packages/convex/authMonitoring.ts`). `account` is a
hash of the Teak user ID, as Convex's other auth logs use; `verification` is
`session`, `connect` (a Connected app) or `stored` (an API key or background
work). A moved account's line also carries `teakUserId`.

Convex's log stream sends these, and a `function_execution` record for every
call, to PostHog Logs (Convex dashboard, production deployment, Settings →
Integrations → Log streams → PostHog, with the project token from
`.agents/guides/analytics.md`). In PostHog:

| Item | What it shows |
| --- | --- |
| Dashboard: Convex after the move | Calls per function per day, and distinct accounts per day by how they signed in |
| Subscription | Emails the dashboard every morning |
| Alert: Moved account reached Convex | Fires when any `convex_owner_call` line has `"moved":true` |

A moved account reaching Convex is refused ("Update Teak"), so the alert
means an old build on a moved account, or something that skipped the edge
proxy. Look up the `teakUserId` in D1 `accounts` and its latest app version.
