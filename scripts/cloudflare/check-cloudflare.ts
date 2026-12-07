#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const WRANGLER_PATH = join(ROOT, "apps/core-worker/wrangler.jsonc");
const PRODUCTION_STORAGE_BUCKET = "teak-files-prod";

type Status = "ok" | "missing" | "different" | "warn";

let failureCount = 0;

const log = (label: string, status: Status, detail?: string) => {
  const blocking = status === "missing" || status === "different";
  let icon = "•";
  if (blocking) {
    icon = "✗";
  } else if (status === "ok") {
    icon = "✓";
  }
  console.log(`${icon} ${label}: ${status}${detail ? ` (${detail})` : ""}`);
  if (blocking) {
    failureCount += 1;
  }
};

interface WranglerConfig {
  ai?: { binding?: string };
  env?: { development?: unknown };
  images?: { binding?: string };
  r2_buckets?: Array<{ binding?: string; bucket_name?: string }>;
}

const checkWrangler = () => {
  console.log("\n== Wrangler (apps/core-worker/wrangler.jsonc) ==");
  if (!existsSync(WRANGLER_PATH)) {
    log("wrangler.jsonc", "missing");
    return;
  }
  let cfg: WranglerConfig;
  try {
    cfg = Bun.JSONC.parse(
      readFileSync(WRANGLER_PATH, "utf-8")
    ) as WranglerConfig;
  } catch (err) {
    log("wrangler.jsonc parse", "different", String(err));
    return;
  }
  const buckets = cfg.r2_buckets ?? [];
  const bucketName = buckets[0]?.bucket_name;
  let bucketStatus: Status = "missing";
  if (bucketName) {
    bucketStatus =
      buckets.length === 1 && bucketName === PRODUCTION_STORAGE_BUCKET
        ? "ok"
        : "different";
  }
  log("top-level bucket", bucketStatus, bucketName ?? "no bucket");
  log(
    "top-level binding BUCKET",
    buckets[0]?.binding === "BUCKET" ? "ok" : "missing"
  );
  log("Images binding", cfg.images?.binding === "IMAGES" ? "ok" : "missing");
  log("AI binding", cfg.ai?.binding === "AI" ? "ok" : "missing");
  log(
    "development env removed",
    cfg.env?.development ? "warn" : "ok",
    cfg.env?.development
      ? "env.development still present"
      : "canonical config prod-only"
  );
};

const main = () => {
  console.log("Cloudflare config check (read-only)");
  checkWrangler();
  if (failureCount > 0) {
    console.log(
      `\nCloudflare config check found ${failureCount} blocking finding${failureCount === 1 ? "" : "s"} (exit 1).`
    );
    process.exitCode = 1;
  } else {
    console.log("\nCloudflare config check found no blocking findings.");
  }
};

if (import.meta.main) {
  main();
}
