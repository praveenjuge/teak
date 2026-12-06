# Settings

Settings is pages under `/settings`: **Account** (`/settings`), **Plan** (`/settings/plan`), **Appearance** (`/settings/appearance`), **Integrations** (`/settings/integrations`), **Security** (`/settings/security`) and **Import & export** (`/settings/data`), each rows of name and control. API keys are created, shown once, and revoked on Integrations.

## Sub-features

- `settings-open`: the Account page with "Signed in as" and "Sign out".
- `settings-account`: Plan and Cards used rows, Keyboard shortcuts, Help links, Version.
- `settings-overview`: below 768 px, "All settings" with a summary per page.
- `settings-nav`: "Settings pages", the breadcrumb, localized headings and titles.
- `app-shell-skip`: "Skip to content" is the first Tab stop.
- `focus-ring`: an instant navy ring (pale blue in dark) on focus.
- `settings-shortcut`: `G` `S` and the palette's "Settings: <page>".
- `settings-theme`: system, light and dark on Appearance.
- `settings-devices`: signed-in devices, 25 at a time, each sign-out-able.
- `settings-data-scope`: each page loads only its own data.
- `settings-apps`: store links for every app and extension.
- `settings-api-key-create`: a named key shown once, with Copy.
- `settings-api-key-revoke`: revoking stops a key and keeps other reveals.
- `settings-api-key-regenerate` replaces a key after a confirmation.
- `settings-plan`: current plan, upgrade or billing, and checkout's return.
- `settings-delete-account` asks for "delete account" in a field that starts empty.
- `settings-legacy-link`: `/settings?dialog=import|export` goes to `/settings/data#import|#export`.
- `not-found`: "Page not found" for unknown URLs, themed.

## How to get to it (user POV)

- Sidebar "Settings", `G` `S`, or `/settings`; any "Upgrade" lands on `/settings/plan`; Security → "Delete your account".

## Driving it with e2e MCP

Preconditions: signed in ([sign-in](./sign-in.md)); no key named for this run (at most 10 active keys).

- **Open.** Title "Settings · Teak", page "Account", "Signed in as" with name and email, "Sign out". At 390 px "All settings" replaces "Settings pages".
- **Account.** Free: "Upgrade to Pro" → `/settings/plan`; Pro: badge "Pro". "Cards used": "N of 200 cards", "M cards left" (Pro: "N cards saved, with no limit."). "Keyboard shortcuts" opens its dialog; Escape returns focus. "Docs", "Changelog", "Help", "Version".
- **Navigate.** "Appearance": `aria-current="page"`, header "Settings › Appearance", title "Appearance · Settings · Teak" (Deutsch "Darstellung · Einstellungen · Teak"). The header "Settings" link and `g` `s` return to `/settings`.
- **Back keeps the library's place.** At 1280×500 on `/`, `window.scrollTo(0, 600)`, open Settings, `back`: `window.scrollY` is 600 once cards load (poll 5 s).
- **Theme.** "Use dark theme": page dark; Account reads "Dark theme · English". Restore "Use system theme". axe `color-contrast` passes in both.
- **Devices.** `/settings/security`: "This device" first, names like "Chrome on Linux", "Signed in <date>, <time>". "Sign out <device>?" and "Sign out all other devices?": Cancel (confirm only on a throwaway account). Over 25, "Show more devices".
- **Data per page.** With `injectFaults(page, { observe })` (`.agents/skills/verify-teak/scripts/app-api-faults.cjs`): Plan and Appearance call none of `securitySessions/listAuthkitSessions`, `apiKeys/listUserApiKeys`, `dataExport/getLatestExport`; Integrations, Security and Import & export one each; Account all three; revisiting Security doesn't ask again.
- **Apps.** "Chrome", "Firefox", "iPhone & Mac", "Android", "Raycast" and "All apps" (teakvault.com/apps).
- **Create a key.** Empty: "No API keys yet. Create one to use the API, the CLI or an MCP client." Clicking "Name for a new key (optional)" focuses the field; `type` "verify-teak run", Enter: "API key created. Copy it now; it is only shown once.", "New API key" and "Copy", and "verify-teak run" over `teakapi_secret_live_<prefix>_••••••••`. Never copy the key out.
- **Regenerate.** "Regenerate …" → "Regenerate key": "API key regenerated. Copy the new key now."
- **Revoke.** With two new keys shown, revoke the older: "Revoke this API key?" (Escape keeps it), then "Revoke key": "API key revoked.", focus on the next "Revoke …" ("Create key" if none), the newer reveal stays. "Revoke all keys" → "Revoke all API keys?": Cancel; never confirm on the shared account.
- **Revoked key stops.** `bun .agents/skills/verify-teak/scripts/api-key.ts mint` (listed "verify-teak"), `check` → 200; revoke it in the list: `check` → 401 within 15 s; `revoke` clears the file. Revoke every key the run made.
- **Plan.** Free: "$99 / year" (selected, "Best value • Save 57%"), "$19 / month", "Continue to checkout" (don't press). Pro: "Teak Pro · Everything, unlimited.", "Manage subscription"; cancelled: "Ends on <date>", "Keep Pro".
- **Back from checkout.** `/settings/plan?checkout=success`: free shows "Finishing your upgrade. This takes a few seconds."; Pro shows "Welcome to Pro!" and drops the param. Real checkout needs Polar (not local).
- **Delete account (don't).** `type` "delete acc", Escape, reopen: empty, "Delete account" disabled.
- **Focus.** Tab on `/settings`: "Skip to content"; Enter, Tab: "Sign out", URL unchanged. The ring shows at once on "Upgrade to Pro" (light and dark).
- **Phone.** 390 px German: summaries wrap, never "…"; the email breaks only before `@`.
- **Old links.** `/settings?dialog=export` → `/settings/data#export` (server 307 on a page load); other values → `/settings`.
- **Not found.** `/does-not-exist-xyz`: "Page not found", "Go to your cards", title "Page not found · Teak", themed.

## Gotchas

- Key, device and app actions run only on their dialog's confirm; "Revoke all keys" kills other recipes' keys too.
- Wait for the status before reading "New API key".
- Screenshots after "Create key" show the full key: keep them out of PRs or revoke first.
- Unnamed keys are "Default API key", hidden in the list.
- "Sign out other devices" does 20 per press; "Sign out <device> (this device)" ends this session.
- Create and regenerate share five a minute ("Too many API keys created. Try again in a minute.").
