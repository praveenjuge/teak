import { Array as Arr, Effect, Stream } from "effect";
import { Xml } from "effect/encoding";

/**
 * Strict XML for the feeds card processing reads (podcast RSS and Atom,
 * arXiv's Atom API), on effect/encoding's Xml. It never expands entities a
 * DOCTYPE declares (no XXE, no entity bombs) and fails on anything that
 * isn't well formed, so callers fall back to htmlparser2, which forgives.
 */

/** No feed Teak reads nests deeper than this. */
const MAX_DEPTH = 64;
/** One feed item or entry; the response itself is capped before this. */
const MAX_ELEMENT_SIZE = 4 * 1024 * 1024;

/** The document's events, all read: strict, so a malformed feed fails. */
const eventsOf = (xml: string) =>
  Stream.make(xml).pipe(
    Stream.pipeThroughChannel(Xml.decodeString({ maxDepth: MAX_DEPTH })),
    Stream.runCollect
  );

const rootName = (events: readonly Xml.Event[]): string | undefined => {
  for (const event of events) {
    if (event._tag === "StartElement") {
      return event.name;
    }
  }
};

/**
 * The elements at the path `pathFor(root)` gives, where `root` is the
 * document's root element as written; `limit` stops after that many.
 */
export const xmlElementsUnder = (
  xml: string,
  pathFor: (root: string) => readonly string[],
  limit = Number.POSITIVE_INFINITY
): Effect.Effect<readonly Xml.Element[], Xml.XmlError> =>
  Effect.gen(function* () {
    const events = yield* eventsOf(xml);
    const root = rootName(events);
    if (root === undefined || !Arr.isArrayNonEmpty(events)) {
      return [];
    }
    return yield* Stream.make(...events).pipe(
      Stream.pipeThroughChannel(
        Xml.elements(pathFor(root), { maxElementSize: MAX_ELEMENT_SIZE })
      ),
      Stream.take(limit),
      Stream.runCollect
    );
  });

/** An element's name in lower case, prefix kept, as htmlparser2 gives it. */
export const nameOf = (element: Xml.Element): string =>
  element.name.toLowerCase();

/** The element children of `element`, in order. */
export const childElements = (element: Xml.Element): Xml.Element[] =>
  element.children.filter(
    (child): child is Xml.Element => typeof child !== "string"
  );

/** All the text inside `element`, nested markup's included, untrimmed. */
export const textOf = (element: Xml.Element): string =>
  element.children
    .map((child) => (typeof child === "string" ? child : textOf(child)))
    .join("");
