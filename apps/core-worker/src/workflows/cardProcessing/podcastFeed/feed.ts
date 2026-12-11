import { Effect } from "effect";
import type { Xml } from "effect/encoding";
import { Parser } from "htmlparser2";
import {
  childElements,
  nameOf,
  textOf,
  xmlElementsUnder,
} from "../xmlDocument";

/** A feed of 5,000 episodes is about 2 MiB; anything past that is dropped. */
export const MAX_FEED_ITEMS = 5000;

export interface FeedItem {
  enclosureLength?: number;
  enclosureType?: string;
  enclosureUrl?: string;
  guid?: string;
  link?: string;
  title?: string;
}

const ITEM_TAGS = new Set(["item", "entry"]);

const positiveInteger = (value: string | undefined): number | undefined => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
};

/** An Atom link or RSS enclosure's audio, when `item` has none yet. */
const takeEnclosure = (
  item: FeedItem,
  attributes: Readonly<Record<string, string>>,
  url: string
) => {
  item.enclosureUrl ??= url;
  item.enclosureType ??= attributes.type || undefined;
  item.enclosureLength ??= positiveInteger(attributes.length);
};

/** One `<item>` or `<entry>`, read the way `parseFeedLoosely` reads it. */
const feedItemOf = (element: Xml.Element): FeedItem => {
  const item: FeedItem = {};
  for (const child of childElements(element)) {
    const name = nameOf(child);
    const { attributes } = child;
    if (name === "enclosure" && attributes.url) {
      takeEnclosure(item, attributes, attributes.url);
    } else if (name === "link" && attributes.href) {
      const rel = (attributes.rel || "alternate").toLowerCase();
      if (rel === "enclosure") {
        takeEnclosure(item, attributes, attributes.href);
      } else if (rel === "alternate") {
        item.link ??= attributes.href;
      }
    }
    const value = textOf(child).trim();
    if (!value) {
      continue;
    }
    if (name === "title") {
      item.title ??= value;
    } else if (name === "link") {
      item.link ??= value;
    } else if (name === "guid" || name === "id") {
      item.guid ??= value;
    }
  }
  return item;
};

/** Where a feed's items are: RSS 2.0 in its channel, Atom and RSS 1.0 at the top. */
const itemPath = (root: string): readonly string[] => {
  switch (root.toLowerCase()) {
    case "rss":
      return [root, "channel", "item"];
    case "feed":
      return [root, "entry"];
    default:
      return [root, "item"];
  }
};

/**
 * A feed's items in order, at most `MAX_FEED_ITEMS`. Read as strict XML
 * first; a feed that isn't well formed (common in the wild) is read again by
 * htmlparser2, which gives what it could. Never fails.
 */
export const feedItems = (xml: string): Effect.Effect<FeedItem[]> =>
  xmlElementsUnder(xml, itemPath, MAX_FEED_ITEMS).pipe(
    Effect.map((elements) => elements.map(feedItemOf)),
    Effect.catch((error) =>
      Effect.logDebug("[podcastFeed] Feed isn't well formed XML", {
        kind: error.kind,
      }).pipe(Effect.as(parseFeedLoosely(xml)))
    )
  );

/** A feed's items in order. Never throws; a malformed feed gives what it read. */
export const parseFeedLoosely = (xml: string): FeedItem[] => {
  const items: FeedItem[] = [];
  const stack: string[] = [];
  // Each open element's text, nested markup's included (an Atom title can
  // be XHTML), kept only inside an item.
  const texts: string[] = [];
  let itemDepth = -1;
  let item: FeedItem | null = null;

  const parser = new Parser(
    {
      onopentag(rawName, attributes) {
        const name = rawName.toLowerCase();
        const parent = stack[stack.length - 1];
        stack.push(name);
        texts.push("");
        if (ITEM_TAGS.has(name)) {
          item = items.length < MAX_FEED_ITEMS ? {} : null;
          itemDepth = stack.length - 1;
          return;
        }
        if (!(item && parent && ITEM_TAGS.has(parent))) {
          return;
        }
        if (name === "enclosure" && attributes.url) {
          item.enclosureUrl ??= attributes.url;
          item.enclosureType ??= attributes.type || undefined;
          item.enclosureLength ??= positiveInteger(attributes.length);
        } else if (name === "link" && attributes.href) {
          // Atom: the episode page, or its audio as rel="enclosure".
          const rel = (attributes.rel || "alternate").toLowerCase();
          if (rel === "enclosure") {
            item.enclosureUrl ??= attributes.href;
            item.enclosureType ??= attributes.type || undefined;
            item.enclosureLength ??= positiveInteger(attributes.length);
          } else if (rel === "alternate") {
            item.link ??= attributes.href;
          }
        }
      },
      ontext(chunk) {
        if (item) {
          for (let i = itemDepth + 1; i < texts.length; i++) {
            texts[i] += chunk;
          }
        }
      },
      onclosetag(rawName) {
        const name = rawName.toLowerCase();
        stack.pop();
        const text = texts.pop() ?? "";
        const parent = stack[stack.length - 1];
        const current: FeedItem | null = item;
        if (ITEM_TAGS.has(name)) {
          if (current) {
            items.push(current);
          }
          item = null;
          itemDepth = -1;
        } else if (current && parent && ITEM_TAGS.has(parent)) {
          const value = text.trim();
          if (value) {
            if (name === "title") {
              current.title ??= value;
            } else if (name === "link") {
              current.link ??= value;
            } else if (name === "guid" || name === "id") {
              current.guid ??= value;
            }
          }
        }
      },
    },
    { decodeEntities: true, xmlMode: true }
  );
  parser.write(xml);
  parser.end();
  return items;
};
