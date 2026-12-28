import { describe, expect, test } from "bun:test";
import { createTeakTranslator } from "@teak/shared/i18n";
import de from "@teak/shared/i18n/messages/de.json";
import { deviceName } from "../SecurityConnections";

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
