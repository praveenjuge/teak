import { describe, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import de from "../../messages/de.json";
import { catalogSchema, Translator, translate } from "../effect";
import { englishMessages } from "../messages";

const inLanguage = (locale: "de" | "en") =>
  Effect.runPromise(
    Effect.all([
      translate("common.save"),
      translate("settings.connections.otherDevicesSignedOut", { count: 2 }),
    ]).pipe(Effect.provide(Translator.layer(locale)))
  );

describe("Translator", () => {
  test("formats the app catalog in the layer's language", async () => {
    expect(await inLanguage("en")).toEqual([
      "Save",
      "Signed out 2 other devices.",
    ]);
    const [save, signedOut] = await inLanguage("de");
    expect(save).toBe("Speichern");
    expect(signedOut).toContain("2");
  });
});

const decode = (catalog: unknown) =>
  Schema.decodeUnknownExit(catalogSchema(englishMessages))(catalog, {
    errors: "all",
    onExcessProperty: "error",
  });

describe("catalogSchema", () => {
  test("a shipped translation fits English", () => {
    expect(decode(de)._tag).toBe("Success");
  });

  test("names a missing key, an extra key and a lost placeholder", () => {
    const broken = structuredClone(de) as Record<string, any>;
    const { save: _save, ...common } = broken.common;
    broken.common = { ...common, extra: "Extra" };
    broken.settings.connections.otherDevicesSignedOut = "Abgemeldet.";
    const exit = decode(broken);
    expect(exit._tag).toBe("Failure");
    const message = String(exit);
    expect(message).toContain("save");
    expect(message).toContain("extra");
    expect(message).toContain("expected plural:count; got no arguments");
  });
});
