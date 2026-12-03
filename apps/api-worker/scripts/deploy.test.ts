import { describe, expect, test } from "bun:test";
import { blockedDeploy, migrationState } from "./deploy";

const CLEAN = "Resource location: remote\n\n✅ No migrations to apply!\n";
const PENDING = "Migrations to be applied:\n│ 0001_users.sql │\n";

describe("the deploy's migration gate", () => {
  test("lets a deploy through when nothing is pending", () => {
    expect(blockedDeploy(migrationState(0, CLEAN))).toBeNull();
  });

  test("stops it while a migration is pending", () => {
    expect(blockedDeploy(migrationState(0, PENDING))).toContain(
      "still has migrations to apply"
    );
  });

  test("stops it, saying why, when the listing fails", () => {
    const state = migrationState(1, "");
    expect(state).toBe("unknown");
    expect(blockedDeploy(state)).toContain("Couldn't list teak-global's");
    // A failed listing is never read as clean, whatever it printed.
    expect(migrationState(1, CLEAN)).toBe("unknown");
  });
});
