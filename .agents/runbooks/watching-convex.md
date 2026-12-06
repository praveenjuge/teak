# Watching Convex

Last reviewed: 2026-12-06


Every account moved off Convex to teak-api in December 2026 (phase 15).
Convex stays up, telling old app builds to update, and we watch it with one rough daily count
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
database I/O a day (Dec 1–4, 2026).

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
