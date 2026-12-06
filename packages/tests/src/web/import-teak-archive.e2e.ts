import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api } from "@teak/shared/appApi";
import { apiFetch } from "../helpers/api";
import { clientFor, createApiAccount, gotoApp } from "../helpers/app";
import { retry } from "../helpers/test";
import { expect, test } from "./fixtures";

interface ImportedCard {
  content?: string;
  tags?: string[];
}

/** Exports another account's vault through the API and saves its ZIP. */
const exportArchiveOf = async (apiKey: string) => {
  const started = await apiFetch("/v1/exports", apiKey, { method: "POST" });
  expect(started.status).toBe(202);
  let downloadUrl = "";
  await retry(
    async () => {
      const latest = await apiFetch("/v1/exports/latest", apiKey);
      const { job } = (await latest.json()) as {
        job: { downloadUrl: string | null; status: string } | null;
      };
      expect(job?.status).toBe("ready");
      downloadUrl = job?.downloadUrl ?? "";
      expect(downloadUrl).toBeTruthy();
    },
    { intervals: [500, 1000], timeout: 90_000 }
  );
  // The signed URL is the local Core Worker's own origin.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const archive = await fetch(downloadUrl);
  expect(archive.status).toBe(200);
  const path = join(mkdtempSync(join(tmpdir(), "teak-archive-")), "vault.zip");
  writeFileSync(path, new Uint8Array(await archive.arrayBuffer()));
  return path;
};

test("a Teak archive from one account imports its cards into another", {
  timeout: 180_000,
}, async ({ browser, screen, library }) => {
  const source = await createApiAccount("archive-source");
  const marker = `archived${Date.now().toString(36)}`;
  await clientFor(source.apiKey).cards.create({
    content: `${marker} note from the archive`,
    tags: [marker],
  });
  const archivePath = await exportArchiveOf(source.apiKey);

  await gotoApp(browser, "/settings/data");
  const panel = screen.getByRole("region", "Import");
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await panel.getByRole("combobox", "Import from").click();
  await screen.getByRole("option", "Teak archive").click();
  await expect(
    panel.getByText("A ZIP from Export your data in Teak.", { exact: false })
  ).toBeVisible();
  await browser
    .locator('input[type="file"][accept=".zip"]')
    .setInputFiles(archivePath);
  await expect(panel.getByText("vault.zip")).toBeVisible();
  await expect(
    panel.getByText("Teak archive ·", { exact: false })
  ).toBeVisible();
  await panel.getByRole("button", "Start import").click();
  await expect(panel.getByText(/^Last import: \d+ created/)).toBeVisible({
    timeout: 120_000,
  });
  await expect(panel.getByText("Items that couldn't be imported")).toHaveCount(
    0
  );

  const imported = (
    (await library.client.query(api.cards.getCards, {
      limit: 100,
    })) as ImportedCard[]
  ).filter((card) => card.content?.startsWith(marker));
  expect(imported).toEqual([
    expect.objectContaining({
      content: `${marker} note from the archive`,
      tags: [marker],
    }),
  ]);
});
