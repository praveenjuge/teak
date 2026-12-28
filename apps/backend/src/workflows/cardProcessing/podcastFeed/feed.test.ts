import { readFileSync } from "node:fs";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Result } from "effect";
import { xmlElementsUnder } from "../xmlDocument";
import { feedItems, MAX_FEED_ITEMS, parseFeedLoosely } from "./feed";

const parseFeed = (xml: string) => Effect.runSync(feedItems(xml));

const fixture = (name: string) =>
  readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");

describe("parseFeed", () => {
  it("reads an RSS 2.0 item's title, link, guid and enclosure", () => {
    const items = parseFeed(fixture("rss.xml"));

    expect(items).toEqual([
      {
        enclosureLength: 20_971_520,
        enclosureType: "audio/mpeg",
        enclosureUrl: "https://cdn.example.com/audio/episode-2.mp3",
        guid: "example-show-2",
        link: "https://podcast.example.com/episodes/2",
        title: "Episode 2: Tides & Moons",
      },
      {
        enclosureLength: 1_048_576,
        enclosureType: "audio/x-m4a",
        enclosureUrl: "https://cdn.example.com/audio/episode-1.m4a",
        guid: "https://podcast.example.com/e/1",
        title: "Episode 1: Rivers",
      },
      {
        link: "https://podcast.example.com/episodes/trailer",
        title: "Bonus: Trailer",
      },
    ]);
  });

  it("reads an Atom entry's alternate link and enclosure link", () => {
    const items = parseFeed(fixture("atom.xml"));

    expect(items).toEqual([
      {
        enclosureLength: 5_242_880,
        enclosureType: "audio/mpeg",
        enclosureUrl: "https://cdn.example.com/atom/mountains.mp3",
        guid: "tag:atom.example.com,2026:mountains",
        link: "https://atom.example.com/mountains/",
        title: "Mountains",
      },
      {
        enclosureType: "audio/mpeg",
        enclosureUrl: "https://cdn.example.com/atom/valleys.mp3",
        guid: "tag:atom.example.com,2026:valleys",
        link: "https://atom.example.com/valleys",
        title: "Valleys",
      },
    ]);
  });

  it("an Atom XHTML title keeps the text of its markup", () => {
    const [entry] = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">Episode <b>7</b>: owls</div></title>
        <id>urn:episode:7</id>
      </entry>
    </feed>`);
    expect(entry).toEqual({ guid: "urn:episode:7", title: "Episode 7: owls" });
  });

  it("the channel's own title and link aren't an item's", () => {
    const items = parseFeed(
      "<rss><channel><title>Show</title><link>https://x.example.com/</link></channel></rss>"
    );

    expect(items).toEqual([]);
  });

  it(`stops at ${MAX_FEED_ITEMS} items`, () => {
    const item = (index: number) =>
      `<item><title>Episode ${index}</title><enclosure url="https://cdn.example.com/${index}.mp3"/></item>`;
    const xml = `<rss><channel>${Array.from(
      { length: MAX_FEED_ITEMS + 10 },
      (_, index) => item(index)
    ).join("")}</channel></rss>`;

    const items = parseFeed(xml);

    expect(items).toHaveLength(MAX_FEED_ITEMS);
    expect(items.at(-1)?.title).toBe(`Episode ${MAX_FEED_ITEMS - 1}`);
  });

  it("malformed XML gives what it read and never throws", () => {
    expect(
      parseFeed(
        "<rss><channel><item><title>Half</title><enclosure url='https://cdn.example.com/a.mp3'"
      )
    ).toEqual([{ title: "Half" }]);
    expect(parseFeed("not xml at all")).toEqual([]);
  });

  it.live("strict and loose reading agree on a well-formed feed", () =>
    Effect.gen(function* () {
      for (const name of ["rss.xml", "atom.xml"]) {
        const strict = yield* Effect.result(
          xmlElementsUnder(fixture(name), () => ["*", "*"])
        );
        expect(Result.isSuccess(strict)).toBe(true);
        expect(parseFeed(fixture(name))).toEqual(
          parseFeedLoosely(fixture(name))
        );
      }
    })
  );

  it("an entity a DOCTYPE declares is never expanded", () => {
    const xml = `<?xml version="1.0"?>
<!DOCTYPE rss [<!ENTITY secret SYSTEM "file:///etc/passwd">]>
<rss><channel><item><title>&secret;</title></item></channel></rss>`;
    expect(JSON.stringify(parseFeed(xml))).not.toContain("root:");
  });

  it("a feed with an HTML entity is read by the loose reader", () => {
    const xml =
      "<rss><channel><item><title>Tea&nbsp;time</title></item></channel></rss>";
    expect(parseFeed(xml)).toEqual(parseFeedLoosely(xml));
    expect(parseFeed(xml)).toHaveLength(1);
  });
});
