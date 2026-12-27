import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test(
  "an export started in Settings becomes a downloadable ZIP and uses the week's export",
  {
    timeout: 150_000,
  },
  ({ browser, screen, webAccount: _signedIn }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/settings/data");
        const panel = screen.getByRole("region", "Export");
        yield* Effect.promise(() =>
          expect(
            panel.getByText(
              "One export per week, available for 7 days after it's ready."
            )
          ).toBeVisible({ timeout: 30_000 })
        );

        // "Cancel export" takes the button's place, so a double-click's second
        // click must not cancel the export the first one started. A small export
        // can be ready before "Cancel export" is ever drawn, so the button isn't
        // checked here (`DataSettings.test.ts` does); the end of the test checks
        // that nothing was canceled.
        yield* Effect.promise(() =>
          panel.getByRole("button", "Start export").dblclick()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByText(
              "Export started. We'll prepare your archive in the background."
            )
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(panel.getByText("Your export is ready")).toBeVisible({
            timeout: 120_000,
          })
        );
        yield* Effect.promise(() =>
          expect(panel.getByText(/^\d+ cards$/)).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(panel.getByText(/^available until /)).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(panel.getByText(/^Next export available /)).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(panel.getByRole("button", "Start export")).toHaveCount(0)
        );
        yield* Effect.promise(() =>
          expect(screen.getByText("Export canceled.")).toHaveCount(0)
        );

        // The browser keeps the file among the run's artifacts, where a test can't
        // read it; the URL the app asked for is the same one it downloaded.
        const downloadUrl = browser.waitForResponse("**/v1/exports/*/download");
        const archive = yield* Effect.promise(() =>
          browser.waitForDownload(() =>
            panel.getByRole("button", "Download archive").click()
          )
        );
        expect(archive.suggestedFilename).toMatch(/^teak-export-.+\.zip$/);
        const { url } = (yield* Effect.promise(() => downloadUrl).pipe(
          Effect.flatMap((value) => Effect.promise(() => value.json()))
        )) as { url: string };
        // The signed URL is the local Core Worker's own origin.
        // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
        const response = yield* Effect.promise(() => fetch(url));
        expect(response.status).toBe(200);
        const bytes = new Uint8Array(
          yield* Effect.promise(() => response.arrayBuffer())
        );
        expect(bytes.length).toBeGreaterThan(1024);
        expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
      })
    )
);
