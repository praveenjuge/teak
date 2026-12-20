import { expect, test } from "bun:test";
import { Effect } from "effect";
import { renderToString } from "react-dom/server";
import { SecurityConnections } from "../SecurityConnections";

// The server can't know the browser's time zone, so a local time it wrote
// would differ from the browser's and break hydration. It writes the line in
// UTC, hidden, so the row wraps as it will once the browser shows local time.
test("the server writes device times in UTC, hidden until hydration", () => {
  const html = renderToString(
    <SecurityConnections
      onLoadMoreSessions={() => undefined}
      onRetrySessions={() => undefined}
      onRevokeConnection={() => Effect.void}
      onRevokeSession={() => Effect.void}
      sessions={[
        {
          id: "session_A",
          current: true,
          signedInAt: Date.UTC(2026, 11, 14, 1, 2),
          lastActiveAt: Date.UTC(2026, 11, 14, 1, 5),
        },
      ]}
      sessionsHasMore={false}
      sessionsLoadingMore={false}
    />
  );

  const detail = html.match(/<p[^>]*>Signed in[^<]*<\/p>/)?.[0] ?? "";
  expect(html).toContain("This device");
  // ICU versions differ on whether they join the date and time with “at” or a comma.
  const utc = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  expect(detail).toContain(
    `Signed in ${utc.format(Date.UTC(2026, 11, 14, 1, 2))}`
  );
  expect(detail).toContain(
    `Last active ${utc.format(Date.UTC(2026, 11, 14, 1, 5))}`
  );
  expect(detail).toContain('aria-hidden="true"');
  expect(detail).toContain("invisible");
});
