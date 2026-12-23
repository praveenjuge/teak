import { describe, expect, test } from "bun:test";
import path from "node:path";
import { cardTypes } from "@teak/shared/constants";
import { extractTypeTable } from "blume/components/content/auto-type-table.ts";

const docsRoot = path.join(import.meta.dir, "..");

const createCardRows = () =>
  extractTypeTable({
    name: "CreateCardBody",
    path: "types/create-card.ts",
    root: docsRoot,
  });

// Extracting the table runs the TypeScript compiler, which can take longer
// than bun's default 5 s on a cold CI runner.
const EXTRACT_TIMEOUT_MS = 30_000;

describe("API guide create-card table", () => {
  test(
    "describes every field it lists",
    async () => {
      const undescribed = (await createCardRows())
        .filter((row) => !row.description)
        .map((row) => row.name);
      expect(undescribed).toEqual([]);
    },
    EXTRACT_TIMEOUT_MS
  );

  test(
    "names every card type in the cardType description",
    async () => {
      const cardType = (await createCardRows()).find(
        (row) => row.name === "cardType"
      );
      for (const type of cardTypes) {
        expect(cardType?.description).toContain(`\`${type}\``);
      }
      expect(cardType?.default).toBe("inferred");
    },
    EXTRACT_TIMEOUT_MS
  );
});
