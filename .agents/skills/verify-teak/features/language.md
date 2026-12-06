# Language

A user picks Teak's language in Settings on the web, Apple and Android apps: English, Español, Português (Brasil), Deutsch, Français, 日本語, 한국어 or 简体中文. It switches in place and saves to the account. Search syntax (`is:fav`, `type:image`, `OR`) stays English. The browser extension follows the account's language once signed in.

## Sub-features

- `language-row`: eight languages in their own names.
- `language-switch`: in-place switch, `<html lang>`, Undo.
- `language-persist`: saved to the account, beating a stale `teak-locale` cookie.
- `language-formats`: localized dates, counts and plurals.
- `language-errors`: known server errors translated.
- `language-pseudo`: `en-XA` in development, exposing misses and overflow.
- `language-api`: read-only `locale` in `/v1/me`, the SDK and `teak whoami`.
- `language-sign-out`: sign-out clears the cookie.
- `apple-language`: the same on Apple, synced both ways, honoring the system per-app language.
- `android-language`: the same on Android, honoring Android 13+'s per-app language.

## How to get to it (user POV)

- Settings → Appearance → "Language"; `?__locale=en-XA` in development.
- Apple: Settings → Language (Mac: General → Language), or the system's per-app language. Android: Settings → Appearance → Language, or system Settings → Apps → Teak Dev → Language.

## Driving it with e2e MCP

Preconditions: start in English.

Steps:

- **Row.** Listbox "Language": eight options with `lang`, e.g. "简体中文 Chinese (Simplified)"; in Deutsch "Français Französisch".
- **Switch.** Pick "Deutsch": without navigation the rows read "Design" and "Sprache", toast "Sprache geändert" with "Rückgängig", `document.documentElement.lang` is `de`; `/` stays German after reload.
- **Undo.** Switch to "日本語", undo: back to German.
- **Persistence.** `GET $SITE/v1/me`: `"locale":"de"`. `bun apps/cli/src/index.ts whoami`: "Language: Deutsch".
- **Account wins.** With the account German, `document.cookie = "teak-locale=ja; path=/"` and reload: German within a second, cookie `teak-locale=de`.
- **Formats.** Select one card, then two: "1 Karte ausgewählt", "2 Karten ausgewählt". Link dates read "24. Okt. 2026". `is:fav type:image` still works.
- **Errors.** A folder with a 301-character name: German length error.
- **Every language.** Screenshot all eight on `/`, a card dialog and Settings at 390 and 1440 px.
- **Pseudo-locale.** `/?__locale=en-XA`: walk every view, dialog, menu and toast; plain English (not server text or search syntax) is a missed string, clipping a layout bug.
- **Sign-out.** In Deutsch, sign out: no `teak-locale` cookie; sign in: German.
- **Apple.** As in [apple](./apple.md): Language → Deutsch turns every screen German with "Rückgängig"; `/v1/me` reads `"de"`. The web on 日本語: the app follows within seconds. iOS per-app Français: relaunches French, `/v1/me` reads `"fr"`.
- **Android.** As in [android](./android.md): Language → Deutsch with a "Rückgängig" snackbar; `/v1/me` `"de"`; the app follows a web change. `adb shell am start -a android.settings.APP_LOCALE_SETTINGS -d package:com.praveenjuge.teak.debug` → Français: reopened, French, `/v1/me` `"fr"`.
- **End to end.** `bun run --cwd packages/tests e2e src/web/language.e2e.ts src/web/i18n-pseudo.e2e.ts`.
- **Clean up.** Language → English; `/v1/me` says `"locale":"en"`.

## Gotchas

- Production ignores the pseudo-locale; it's never saved, so the select shows English.
- Server-made text stays English: link facts, bylines, prices, import errors, connection names, and the API, MCP and CLI.
- Signed in, native apps use the account's language (English if never chosen); signed out, the device's.
- The Mac Debug app shares `com.praveenjuge.teak` with an installed Teak: afterwards `defaults delete com.praveenjuge.teak` `AppleLanguages`, `teak.language.applied` and `teak.language.pending`, and `PlistBuddy -c "Delete :teak.language"` on the `group.com.praveenjuge.teak` container's plist.
- To set the account's language directly: `POST <apiOrigin>/app/settings/preferences/setLocale` with `{"locale":"de"}` and a session token (`scripts/api-key.ts session`, or Apple's `TEAK_UI_TEST_SESSION`).
- Apple system controls switch only after a relaunch.
