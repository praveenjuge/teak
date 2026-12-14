import { expect, test } from "bun:test";
import { Effect } from "effect";
import { renderToString } from "react-dom/server";
import { SecurityConnections } from "../SecurityConnections";

// The server formats in its own time zone, so a sign-in time it wrote would
// differ from the browser's and break hydration. It lists the devices with
// an empty detail line of the same height, and the browser adds the times.
test("the server lists devices without their sign-in times", () => {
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

  expect(html).toContain("This device");
  expect(html).not.toContain("Signed in");
  expect(html).not.toContain("2026");
  expect(html).toContain(" ");
});
