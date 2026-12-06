import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("an export started in Settings becomes a downloadable ZIP and uses the week's export", {
  timeout: 150_000,
}, async ({ browser, screen, webAccount: _signedIn }) => {
  await gotoApp(browser, "/settings/data");
  const panel = screen.getByRole("region", "Export");
  await expect(
    panel.getByText(
      "One export per week, available for 7 days after it's ready."
    )
  ).toBeVisible({ timeout: 30_000 });

  // "Cancel export" takes the button's place, so a double-click's second
  // click must not cancel the export the first one started.
  await panel.getByRole("button", "Start export").dblclick();
  await expect(
    screen.getByText(
      "Export started. We'll prepare your archive in the background."
    )
  ).toBeVisible();
  await expect(panel.getByRole("button", "Cancel export")).toBeVisible();

  await expect(panel.getByText("Your export is ready")).toBeVisible({
    timeout: 120_000,
  });
  await expect(panel.getByText(/^\d+ cards$/)).toBeVisible();
  await expect(panel.getByText(/^available until /)).toBeVisible();
  // The weekly limit holds while this archive waits to be downloaded.
  await expect(panel.getByText(/^Next export available /)).toBeVisible();
  await expect(panel.getByRole("button", "Start export")).toHaveCount(0);
  await expect(screen.getByText("Export canceled.")).toHaveCount(0);

  // The browser keeps the file among the run's artifacts, where a test can't
  // read it; the URL the app asked for is the same one it downloaded.
  const downloadUrl = browser.waitForResponse(
    "**/app/dataExport/getExportDownloadUrl"
  );
  const archive = await browser.waitForDownload(() =>
    panel.getByRole("button", "Download archive").click()
  );
  expect(archive.suggestedFilename).toMatch(/^teak-export-.+\.zip$/);
  const { url } = (await (await downloadUrl).json()) as { url: string };
  // The signed URL is the local Core Worker's own origin.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(url);
  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(bytes.length).toBeGreaterThan(1024);
  // A ZIP starts with the local file header signature "PK\x03\x04".
  expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
});
