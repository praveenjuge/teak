import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import de from "@teak/i18n/messages/de.json";

// The device list itself (order, "This device", sign out the others) is
// proved by settings-account.e2e.ts against a real account.
if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { createTeakTranslator } = await import("@teak/i18n");
const { deviceName } = await import("../SecurityConnections");

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

describe("deviceName", () => {
  const t = createTeakTranslator("de", de as never, "settings.connections");

  test("words the server's parts in the UI's language", () => {
    expect(
      deviceName(
        {
          name: "Chrome on Linux",
          agent: { kind: "browser", browser: "chrome", os: "linux" },
        },
        t
      )
    ).toBe("Chrome unter Linux");
    expect(deviceName({ name: "x", agent: { kind: "extension" } }, t)).toBe(
      "Teak-Browsererweiterung"
    );
    expect(deviceName({ name: "x", agent: { kind: "unknown" } }, t)).toBe(
      "Unbekanntes Gerät"
    );
    expect(
      deviceName({ name: "x", agent: { kind: "browser", os: "windows" } }, t)
    ).toBe("Browser unter Windows");
  });

  test("an older server's English name shows as it is", () => {
    expect(deviceName({ name: "Chrome on Linux" }, t)).toBe("Chrome on Linux");
  });
});
