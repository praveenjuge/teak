import { expect, test } from "bun:test";
import english from "@teak/shared/i18n/messages/en.json";
import {
  firstLoadEnglish,
  laterSettings,
  laterSettingsUsed,
} from "../../scripts/precompileMessagesPlugin";
import { stripDescriptions } from "../../scripts/stripApiDocsPlugin";

test("the first load and Settings have all the web app's English between them", () => {
  const first = firstLoadEnglish(english);
  const { extension: _, mcpApp: __, ...web } = english;
  expect({
    ...first,
    settings: { ...(first.settings as object), ...laterSettings(english) },
  }).toEqual(web);
  expect(first.settings).not.toHaveProperty("import");
});

test("finds the settings words a module needs Settings' English for", () => {
  expect(
    laterSettingsUsed(`i18n.t("settings.nav")(id); i18n.t(
      "settings.import"
    )("title")`)
  ).toEqual(["import"]);
});

test("takes only the documentation out of an API schema, line for line", () => {
  const source = [
    "export const card = Schema.Struct({",
    "  description: Schema.String,",
    '  id: Schema.String.annotate({ identifier: "Id", description: "The id" }),',
    "  url: Url.annotate({",
    "    description:",
    "      `Where it is`,",
    "  }),",
    "});",
  ].join("\n");
  const stripped = stripDescriptions(source);
  expect(stripped.replaceAll(/[^\S\n]+/g, " ")).toBe(
    [
      "export const card = Schema.Struct({",
      " description: Schema.String,",
      ' id: Schema.String.annotate({ identifier: "Id", }),',
      " url: Url.annotate({",
      " ",
      " ",
      " }),",
      "});",
    ].join("\n")
  );
});
