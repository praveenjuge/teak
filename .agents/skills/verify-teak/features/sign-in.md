# Sign in and sign out

A signed-out visitor to any app route signs in with email and password on Teak's hosted WorkOS page and lands back in their library. A signed-in visitor goes from a sign-in or sign-up link straight into the app, and teakvault.com shows them "Open Teak". Signing out from Settings or the command palette returns to the hosted sign-in page.

## Sub-features

- `auth-redirect`: anonymous app routes go to the hosted page (`loadAppSession`).
- `auth-sign-in`: email step, then password step.
- `auth-return` lands on `next`, or `/`.
- `auth-signed-in-entry`: signed in, `/sign-in` and `/sign-up` skip to `next`; `?reauth=1` and `?renew=1` don't.
- `app-loading-frame`: a wordless frame, never a spinner, sized by the `sidebar_state` and `sidebar_width` cookies.
- `auth-site-hint`: cookie `teak_session_hint=1` makes teakvault.com show "Open Teak".
- `auth-sign-out-settings` signs out from Settings.
- `auth-sign-out-palette` signs out from the command palette.
- `auth-first-sign-in`: the first sign-in creates the account from the session's claims.
- `auth-first-paint`: page loads are server-rendered and hydrate without losing input.

## How to get to it (user POV)

- Any app URL or `/sign-in` signed out; Settings → "Sign out" or Ctrl+K → "sign out"; teakvault.com's header (locally `bun run --cwd apps/docs build:site`, then `bunx blume preview` in `apps/docs`).

## Driving it with e2e MCP

Preconditions: `open_session` starts signed out; credentials are `account.email` and `account.password` in `.agents/.state/stack.json`.

- **Redirect.** `open_session` lands on the emulator (`urls.emulatorOrigin`) with "Email". `curl -sD - -o /dev/null -H 'accept: text/html' <app>/settings` answers 307 to `/user_management/authorize` with a `wos-auth-verifier` cookie; `accept: application/json` answers 406. Client navigation goes via `/sign-in?next=%2Fsettings`.
- **Sign in.** Email, "Continue", password, "Continue": `/` with "Everything" and "Search everything".
- **Deep link.** Signed out, `/settings`, sign in: lands on `/settings`.
- **Sign out (Settings).** "Sign out" goes via `/sign-in` (not `/login`) to the emulator's "Email"; `/settings` then shows the emulator.
- **Signed-in entry.** `/sign-in?next=%2Fsettings` opens `/settings` without leaving `localhost`; `/sign-up` opens `/`.
- **Site hint.** `teak_session_hint=1` is set on sign-in and cleared on sign-out. On the built site with it: "Open Teak", no "Login" or "Register".
- **First paint.** Scripted `GET /` (session cookies, `accept: text/html`) holds `data-slot="first-paint-grid"` with real cards; placeholders only means the server's `listLibraryCards` read (`loadPageQueries`, over the `CORE_WORKER` binding) missed the 600 ms budget (reload) or its arguments drifted (such as `excludePinned`). No `layout-shift` at 1440 or 390 px.
- **Search and empty views.** `/?q=<word>` and an empty `/archive` log neither "Switched to client rendering because the server rendering errored" nor "Hydration failed"; with `/assets/**.js` blocked, `/archive` shows "Nothing archived. Archive a card to keep it out of your library.".
- **Early input.** Six reloads of `/`: after `html[data-hydrated]`, fill "Search everything" at once; 3 s later it's kept.
- **Loading frame.** Serve the HTML burst with `data-slot="app-loading-shell"` with `/assets/**.js` blocked: sidebar, header, search, placeholders, no spinner (48 px rail with `sidebar_state=false`). Loading `/` normally, `[data-card-id]` never exceeds 30, and the first-paint grid is `aria-hidden="true"` and `inert`.
- **Slow session check.** After a warm load, hang API calls with ``context.route(`${apiOrigin}/v1/**`, () => {})`` and reload: the grid stays 12 s, no "We couldn't check your session."
- **Sign out (palette).** Control+k, "sign out", Enter: the emulator page.

**First sign-in** (local stacks):

- `POST <emulatorOrigin>/user_management/users` with `Authorization: Bearer sk_test_default` and `{"email":"dev+verify-<run-id>@example.org","email_verified":true,"first_name":"Verify","last_name":"Run","password":"…"}`.
- `sqlite3 "file:<D1 file>?immutable=1" "SELECT email, email_verified, name FROM users WHERE workos_user_id = '<id>'"` prints nothing ([backend](./backend.md) has the D1 file).
- Sign in: `/` opens within seconds; the query now prints the address, `1`, "Verify Run". Delete the account from Settings → Security.

## Gotchas

- Hosted WorkOS says "Continue with email" and "Sign in"; the emulator says "Continue". Never use its social sign-in links.
- "Verify your email" means the wrong account.
- On `127.0.0.1` set the hint cookie by hand.
- Make new accounts only on a local stack (`src/journey/01-signup.e2e.ts`).
- Assert the emulator's "Email" after sign-out, not a toast.
- Security's device sign-outs end sessions, other runs' included.
- "Please sign in again.", "We couldn't check your session", 503 "Sign-in is temporarily unavailable" or 400 "Invalid sign-in origin.": reopen the session, run the doctor, read `.agents/.state/stack.log`.
