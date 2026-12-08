# Import and export

Bringing cards in from other apps or a Teak archive, and exporting every card and file as a ZIP. Features: [Import](#import), [Export](#export).

## Sub-features

### Import

Settings → Import & export brings in bookmarks, CSVs, text files of links, named services and Teak archives, in the background, with a summary and a report of failed rows.

- `import-picker`: the source list.
- `import-csv`: known columns and aliases; comma, semicolon or tab.
- `import-csv-missing-url`: no url column stops the import.
- `import-csv-malformed`: a broken row fails alone.
- `import-links`: one link per line, optionally " | Title".
- `import-report`: failed rows, copyable and downloadable.
- `import-last`: the last import's summary.
- `import-duplicates`: saved or repeated links skipped by URL key.
- `import-archive-partial`: one bad archive file fails only its card.

### Export

Settings → Import & export → Export makes one ZIP of every card outside Trash with its files, a bookmarks file and a spreadsheet. It runs in the background once a week per account; the archive downloads for 7 days.

- `export-start`: "Start export" becomes "Cancel export"; clicks in the first second are ignored, so a double-click never cancels.
- `export-progress`: "Preparing your export…", "Snapshotting your cards" with a count, "Building your archive…".
- `export-ready`: "Your export is ready" with count, size, files left out, "available until <date>", "Download archive", and "Next export available <date>" while the weekly limit holds ("One export per week, available for 7 days after it's ready." after).
- `export-quota`: with no archive and the week not over, a disabled "Available in <countdown>" and "You've used this week's export."

## How to get to it (user POV)

### Import

- Settings → "Import & export" (`/settings/data`) → region "Import", or the palette's "Import".

### Export

- Settings → "Import & export" (`/settings/data`) → "Export", or the palette's "Export".

## Driving it with e2e MCP, the e2e runner, curl and the CLI

### Import

**Proved by** `bunx e2e run src/web/import-csv.e2e.ts src/web/import-teak-archive.e2e.ts` from `packages/tests` (Import a CSV, Missing url column, Teak archive fixture).

Preconditions: no import running. Fixtures in `packages/tests/src/web/import-fixtures/` (upload paths relative to `packages/tests`): `full.csv`, `aliases.csv`, `no-url.csv`, `variants.csv`, `unsafe-urls.csv`, `semicolon.csv`, `unclosed-quote.csv`, `links.txt`. Edge-case files are in `apps/core-worker/src/importExport/sources/fixtures/`.

Steps:

- **Picker.** "Import from" lists, in order: "Browser bookmarks", "CSV file", "Text file of links", "Pocket", "Raindrop.io", "Instapaper", "Readwise Reader", "Omnivore", "Linkwarden", "mymind", "Teak archive".
- **CSV hint.** "CSV file" → "Example": `url,title,tags,folder,note,created` and a row that scrolls in its block at 390 px.
- **Semicolons.** `semicolon.csv`: "2 created, 0 skipped", card "Semicolon; title" tagged "a", "b".
- **A broken row.** `unclosed-quote.csv`: "2 created, 0 skipped, 2 failed"; "Row 2" with "This row has a quote that is never closed. …" and "Space in link" with "Row 5: CSV link isn't a valid web address".
- **Duplicates and the report.** `variants.csv`: "1 created, 2 skipped"; again: "0 created, 3 skipped". `unsafe-urls.csv`: "1 created", "3 failed": "Script" with "Row 2: CSV link is unsafe…", "Data" with "Row 3: …", "No link" with "Row 4 has no url" (no "Row 4" label above).

  ```bash
  python3 -I - teak-export-<date>.zip broken.zip "files/<card id>-<marker>-c.png" <<'PY'
  import sys
  src, dst, name = sys.argv[1], sys.argv[2], sys.argv[3].encode()
  d = bytearray(open(src, "rb").read())
  i = d.find(name)
  while d[i - 30:i - 26] != b"PK\x03\x04":
      assert i >= 0, "no local header for that name"
      i = d.find(name, i + 1)
  d[i + len(name) - 1] = ord("x")  # .png -> .pnx in the local header only
  open(dst, "wb").write(d)
  PY
  ```

- **Teak archive with one bad file.** Make a fresh emulator user: `POST <emulatorOrigin>/user_management/users` with `Authorization: Bearer sk_test_default` and `{"email", "email_verified": true, "first_name", "last_name", "password"}`; sign in as it ([sign-in](./account.md#sign-in-and-sign-out)). "Teak archive" ("Up to 5.0 GB."), set `broken.zip` on `input[type=file][accept=".zip"]`, "Start import": "Last import: 36 created, 1 skipped, 1 failed — just now" (from a 38-card export; always exactly 1 failed). Only "<marker>-c.png" fails ("This file couldn't be imported from the archive. Upload it on its own.", also in `teak-import-report.txt`); "-a", "-b", "-d" import with images.
- **Text file of links.** `links.txt`: "3 created, 0 skipped, 1 failed", the third titled "Third | with a pipe"; "not a link line" with "Line 6 isn't a link".
- **Clean up.** Trash imported cards and folders ("Work / Design", "Reading", "Projects / Teak"), delete the fresh account, and delete the marked images forever.

### Export

**Proved by** `bunx e2e run src/web/export.e2e.ts src/journey/15-background-work.e2e.ts` from `packages/tests` (Ready).

Precondition: signed in ([sign-in](./account.md#sign-in-and-sign-out)) on a fresh local-stack account; an export uses the account's week.

Steps:

- **Double-click.** Two `tap`s on "Start export" within a second: "Export started. …", "Cancel export", "Preparing your export…" or "Snapshotting your cards"; no "Export canceled.".
- **Cancel still works.** After two seconds, "Cancel export": "Export canceled."

## Gotchas

### Import

- A new import mode needs the Core Worker deployed: the backend checks the mode and the Workflow parses it.
- `bun test apps/core-worker/src/importExport` runs the parsers.
- Rows count like a spreadsheet (header is row 1).
- Free plan stops at 200 cards and slows after 30: use an account with room.
- Deleting a file from an archive doesn't test `import-archive-partial` ("Missing ZIP entry" is caught before extraction); use the header change.
- The cause of an extraction failure is in the Core Worker log as `[workflows/import] file extraction failed` with its `failureClass`, locally in `.agents/.state/stack.log`.
- Export runs once a week per account: keep the first ZIP.

### Export

- The week counts from the start, so "Next export available" can precede "available until".
- A canceled export still uses the week.
- The countdown refreshes every 30 seconds.
