import { describe, expect, test } from "bun:test";
import {
  IMPORT_MODES,
  IMPORT_PICKER_MODES,
  importFileMatches,
  isImportMode,
} from "../../files/importSources";

describe("IMPORT_PICKER_MODES", () => {
  test("offers general sources first, the services next and Teak archive last", () => {
    expect(IMPORT_PICKER_MODES).toEqual([
      "bookmarks",
      "csv",
      "links",
      "pocket",
      "raindrop",
      "instapaper",
      "readwise",
      "omnivore",
      "linkwarden",
      "mymind",
      "archive",
    ]);
  });

  test("offers every mode", () => {
    expect([...IMPORT_PICKER_MODES].sort()).toEqual([...IMPORT_MODES].sort());
    expect(isImportMode("onetab")).toBe(false);
  });

  test("CSV takes .csv files and text files of links take .txt", () => {
    expect(importFileMatches("csv", "Links.CSV")).toBe(true);
    expect(importFileMatches("csv", "links.txt")).toBe(false);
    expect(importFileMatches("links", "tabs.txt")).toBe(true);
  });
});
