import { describe, expect, it } from "@teak/effect-test";
import { parseSearchQuery } from "@teak/shared/search/qualifiers";
import { Effect, Option } from "effect";
import { readSearchDates, understoodSearch } from "./searchUnderstood";

// Tuesday, 02:00 in Paris; still Monday evening in New York.
const NOW = Date.UTC(2024, 5, 11, 0, 0);

const read = (params: Record<string, string>) =>
  Effect.map(
    readSearchDates(new URLSearchParams(params), NOW),
    ({ date, query, restore }) => ({
      after: Number(query.get("createdAfter")),
      before: Number(query.get("createdBefore")),
      date: Option.getOrNull(date),
      q: query.get("q"),
      query,
      restore,
    })
  );

describe("readSearchDates", () => {
  it.live("reads date words by the caller's calendar", () =>
    Effect.gen(function* () {
      const paris = yield* read({ date: "today", timeZone: "Europe/Paris" });
      expect(paris.after).toBe(Date.UTC(2024, 5, 10, 22));
      expect(paris.before).toBe(Date.UTC(2024, 5, 11, 22) - 1);
      const newYork = yield* read({
        date: "today",
        timeZone: "America/New_York",
      });
      expect(newYork.after).toBe(Date.UTC(2024, 5, 10, 4));
      const utc = yield* read({ date: "June 2024" });
      expect(utc.after).toBe(Date.UTC(2024, 5, 1));
      expect(utc.before).toBe(Date.UTC(2024, 6, 1) - 1);
      expect(utc.query.has("date")).toBe(false);
    })
  );

  it.live("a range over a clock change starts and ends at midnight", () =>
    Effect.gen(function* () {
      const march = yield* read({
        date: "march 2024",
        timeZone: "Europe/Paris",
      });
      expect(march.after).toBe(Date.UTC(2024, 1, 29, 23));
      expect(march.before).toBe(Date.UTC(2024, 2, 31, 22) - 1);
    })
  );

  it.live("finds a date beside the words only for a caller with a zone", () =>
    Effect.gen(function* () {
      const after = yield* read({ q: "figma  last week", timeZone: "UTC" });
      expect(after.q).toBe("figma");
      expect(after.date).toMatchObject({
        label: "Last Week",
        words: "last week",
      });
      expect(after.after).toBe(Date.UTC(2024, 5, 2));
      expect(after.restore("sigma")).toBe("sigma last week");
      const before = yield* read({ q: "yesterday figma", timeZone: "UTC" });
      expect(before.date?.words).toBe("yesterday");
      expect(before.restore("sigma")).toBe("yesterday sigma");
      expect((yield* read({ q: "last week", timeZone: "UTC" })).q).toBe("");
      expect((yield* read({ q: "figma last week" })).q).toBe("figma last week");
      const dated = yield* read({
        createdAfter: "5",
        q: "figma last week",
        timeZone: "UTC",
      });
      expect(dated).toMatchObject({
        after: 5,
        date: null,
        q: "figma last week",
      });
    })
  );

  it.live("createdAfter and createdBefore win over the words", () =>
    Effect.gen(function* () {
      const found = yield* read({ createdAfter: "5", date: "today" });
      expect(found.after).toBe(5);
      expect(found.before).toBe(Date.UTC(2024, 5, 12) - 1);
      expect(found.date?.range).toEqual({
        end: Date.UTC(2024, 5, 12),
        start: 5,
      });
    })
  );

  it.live("refuses words and zones it can't read", () =>
    Effect.gen(function* () {
      for (const params of [
        { date: "sometime" },
        { date: "today", timeZone: "Mars/Base" },
      ]) {
        const refused = yield* Effect.flip(read(params));
        expect(JSON.stringify(refused)).toContain("INVALID_INPUT");
      }
    })
  );
});

describe("understoodSearch", () => {
  it.effect("names the words, phrases and filters", () =>
    Effect.sync(() => {
      expect(
        understoodSearch(
          parseSearchQuery(
            'chair "reading nook" tag:home -type:link -lamp (site:a.com OR site:b.com)'
          ),
          Option.none()
        )
      ).toEqual({
        words: ["chair"],
        phrases: ["reading nook"],
        filters: [
          { key: "tag", value: "home", query: "tag:home" },
          { key: "type", value: "link", query: "-type:link", excluded: true },
          { key: "words", value: "lamp", query: "-lamp", excluded: true },
          {
            key: "any",
            value: "(site:a.com OR site:b.com)",
            query: "(site:a.com OR site:b.com)",
          },
        ],
      });
    })
  );
});
