import { expect, test } from "bun:test";
import { englishMessages } from "@teak/shared/i18n";
import { makeTranslations } from "@/lib/i18n";
import { draftOf, readRules, rulesFields } from "../folderRules";

const words = makeTranslations({ locale: "en", messages: englishMessages });

test("a saved #secret auto-tag isn't a hidden tag, so it doesn't warn", () => {
  const warning = (tag: string) => {
    const saved = { autoFile: null, autoTags: [tag] };
    const draft = draftOf(saved);
    const rules = readRules(draft, saved, undefined);
    return rulesFields(draft, rules, null, words).hiddenWarning;
  };
  expect(warning("secret")).toContain("because of the tag secret");
  expect(warning("#secret")).toBeNull();
});
