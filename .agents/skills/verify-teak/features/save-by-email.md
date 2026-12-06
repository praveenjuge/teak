# Save by email

A user turns on Save by email in Settings and sends or forwards anything to `save@in.teakvault.com` from their sign-in email. A short one-link email becomes a link card; anything else becomes a note headed with the subject; attachments become their own cards. All are tagged `email`. Refused mail is rejected at delivery; mail past 60 an hour or at the free 200-card limit is dropped without a reply.

## Sub-features

- `email-settings`: switch, address, sender, last email.
- `email-note`: a clean note from a newsletter.
- `email-link`: a one-link email as a link card.
- `email-attachments`: each attachment a card.
- `email-refused`: refusals and once-only redelivery.

## How to get to it (user POV)

- Settings → Integrations (`/settings/integrations`) → "Save by email"; search `#email`.

## Driving it with e2e MCP

Preconditions: the `email-in` and `email-attachments` packs are Convex-only ([README](./README.md), "Seeding a pack"): locally, mail what a step needs through the Core Worker's email handler (`POST <coreWorker origin>/cdn-cgi/local/email`), as `packages/tests/src/journey/16-email-in.e2e.ts` does, or report it unreachable. On dev, Email Routing on `in-dev.teakvault.com` delivers to `core-worker-dev` (`apps/core-worker/README.md`).

- **Settings.** Account's summary reads "Save by email on · …". On Integrations: switch checked, the address, "Send from <sign-in email>…  Last email received …". "Copy address" → "Address copied". Off: the address goes and Account reads "Save by email off". Turn it back on.
- **Note.** `#scenario-email-in`: "The Weekly Leaf — issue 12" links "Read: Why maples blush" to `https://example.com/maples`, no tracking images or "utm_".
- **Link.** `example.com/essays/slow-reading` has the note "Worth a read:".
- **Attachments.** `#scenario-email-attachments`: the note plus "Itinerary.pdf", "Receipt.pdf", two "Scan.pdf", "請求書.pdf", "Notes from the workshop.docx", "A 24 MB annual report.pdf".
- **End to end.** `bun run --cwd packages/tests e2e src/journey/16-email-in.e2e.ts`: off and failing-DMARC mail refused; after "Turn on", a note and its PDF tagged `email`; a redelivery adds nothing.
- **Dev.** Forward a newsletter and a PDF email to `save@in-dev.teakvault.com` from the sign-in mailbox: cards within a minute. Another mailbox bounces "This address can't save to Teak".

## Gotchas

- Only the sign-in email is accepted (case-insensitive), not aliases or forwarders.
- Over the limits, mail is dropped silently.
- Email Routing takes up to 25 MiB, about 18 MB of attachments.
- The address comes from `inboundEmailDomain` in `packages/files-protocol/src/inboundEmail.ts` (`in.teakvault.com` when unset).
- An unnamed attachment of a known type becomes `attachment-<n>.<extension>` (`packages/convex/shared/fileFormats.ts`); `bun test apps/core-worker/src/email/attachments.test.ts`.
