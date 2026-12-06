# Watching Convex

Last reviewed: 2026-12-06


Every account is on teak-api. Convex stays up only to tell old app builds to
update; watch it with one daily count from Convex's own usage totals.

From `packages/convex`, naming production explicitly (a worktree's
`.env.local` may point `--prod` elsewhere):

```bash
bunx convex deployment usage --deployment uncommon-ladybug-882 --json | jq '{calls: .metrics.functionCalls.usage, databaseIoGb: .metrics.databaseIoGb.usage}'
```

`current_day` is the UTC day so far, `current_month` the month so far. Read
it daily at about the same time and note `current_month`: the difference from
the last reading is the last day's function calls (including Convex's own
crons) and database I/O (reads and writes, GB). Before the move, production
ran about 14,000 calls and 0.17 GB a day.

It can't show which accounts or functions call Convex, whether a moved
account is being refused with "Update Teak", or anything within the day. For
those, watch `bunx convex logs --prod` or Convex's Logs page live; nothing
keeps them.
