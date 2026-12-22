import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { apiFetch } from "../helpers/api";
import { clientFor, createApiAccount, gotoApp } from "../helpers/app";
import { retry } from "../helpers/test";
import { expect, test } from "./fixtures";

const exportArchiveOf = Effect.fnUntraced(function* (apiKey: string) {
  const started = yield* apiFetch("/v1/exports", apiKey, { method: "POST" });
  expect(started.status).toBe(202);
  let downloadUrl = "";
  yield* retry(
    Effect.gen(function* () {
      const latest = yield* apiFetch("/v1/exports/latest", apiKey);
      const { job } = (yield* Effect.promise(() => latest.json())) as {
        job: { downloadUrl: string | null; status: string } | null;
      };
      expect(job?.status).toBe("ready");
      downloadUrl = job?.downloadUrl ?? "";
      expect(downloadUrl).toBeTruthy();
    }),
    { intervals: [500, 1000], timeout: 90_000 }
  );
  // The signed URL is the local Core Worker's own origin.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const archive = yield* Effect.promise(() => fetch(downloadUrl));
  expect(archive.status).toBe(200);
  const path = join(mkdtempSync(join(tmpdir(), "teak-archive-")), "vault.zip");
  writeFileSync(
    path,
    new Uint8Array(yield* Effect.promise(() => archive.arrayBuffer()))
  );
  return path;
});

test(
  "a Teak archive from one account imports its cards into another",
  {
    timeout: 180_000,
  },
  ({ browser, screen, library }) =>
    runSpec(
      Effect.gen(function* () {
        const source = yield* createApiAccount("archive-source");
        const marker = `archived${Date.now().toString(36)}`;
        yield* Effect.promise(() =>
          clientFor(source.apiKey).cards.create({
            content: `${marker} note from the archive`,
            tags: [marker],
          })
        );
        const archivePath = yield* exportArchiveOf(source.apiKey);

        yield* gotoApp(browser, "/settings/data");
        const panel = screen.getByRole("region", "Import");
        yield* Effect.promise(() =>
          expect(panel).toBeVisible({ timeout: 30_000 })
        );
        yield* Effect.promise(() =>
          panel.getByRole("combobox", "Import from").click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("option", "Teak archive").click()
        );
        yield* Effect.promise(() =>
          expect(
            panel.getByText("A ZIP from Export your data in Teak.", {
              exact: false,
            })
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          browser
            .locator('input[type="file"][accept=".zip"]')
            .setInputFiles(archivePath)
        );
        yield* Effect.promise(() =>
          expect(panel.getByText("vault.zip")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            panel.getByText("Teak archive ·", { exact: false })
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          panel.getByRole("button", "Start import").click()
        );
        yield* Effect.promise(() =>
          expect(panel.getByText(/^Last import: \d+ created/)).toBeVisible({
            timeout: 120_000,
          })
        );
        yield* Effect.promise(() =>
          expect(
            panel.getByText("Items that couldn't be imported")
          ).toHaveCount(0)
        );

        const imported = (yield* Effect.promise(() =>
          library.client.cards.list({ include: "content", limit: 100 })
        )).items.filter((card) => card.content?.startsWith(marker));
        expect(imported).toEqual([
          expect.objectContaining({
            content: `${marker} note from the archive`,
            tags: [marker],
          }),
        ]);
      })
    )
);
