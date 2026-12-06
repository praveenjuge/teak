# Export

Settings → Import & export → Export makes one ZIP of every card outside Trash with its files, a bookmarks file and a spreadsheet. It runs in the background once a week per account; the archive downloads for 7 days.

## Sub-features

- `export-start`: "Start export" becomes "Cancel export"; clicks in the first second are ignored, so a double-click never cancels.
- `export-progress`: "Preparing your export…", "Snapshotting your cards" with a count, "Building your archive…".
- `export-ready`: "Your export is ready" with count, size, files left out, "available until <date>", "Download archive", and "Next export available <date>" while the weekly limit holds ("One export per week, available for 7 days after it's ready." after).
- `export-quota`: with no archive and the week not over, a disabled "Available in <countdown>" and "You've used this week's export."

## How to get to it (user POV)

- Settings → "Import & export" (`/settings/data`) → "Export", or the palette's "Export".

## Driving it with e2e MCP

Precondition: signed in ([sign-in](./sign-in.md)) on a fresh local-stack account; an export uses the account's week.

Steps:

- **Double-click.** Two `tap`s on "Start export" within a second: "Export started. …", "Cancel export", "Preparing your export…" or "Snapshotting your cards"; no "Export canceled.".
- **Cancel still works.** After two seconds, "Cancel export": "Export canceled."
- **Ready.** On another fresh account, wait for "Your export is ready", "available until <date>" and "Next export available <date>" ~7 days after the start. Screenshot at 390 and 1440 px.

## Gotchas

- The week counts from the start, so "Next export available" can precede "available until".
- A canceled export still uses the week.
- The countdown refreshes every 30 seconds.
