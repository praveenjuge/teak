import { Array as Arr, Effect, Stream } from "effect";
import { Xml } from "effect/encoding";

/**
 * Strict XML for the feeds card processing reads (podcast RSS and Atom,
 * arXiv's Atom API), on effect/encoding's Xml. It never expands entities a
 * DOCTYPE declares (no XXE, no entity bombs) and fails on anything that
 * isn't well formed, so callers fall back to htmlparser2, which forgives.
 */

const MAX_DEPTH = 64;
const MAX_ELEMENT_SIZE = 4 * 1024 * 1024;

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

export const nameOf = (element: Xml.Element): string =>
  element.name.toLowerCase();

export const childElements = (element: Xml.Element): Xml.Element[] =>
  element.children.filter(
    (child): child is Xml.Element => typeof child !== "string"
  );

export const textOf = (element: Xml.Element): string =>
  element.children
    .map((child) => (typeof child === "string" ? child : textOf(child)))
    .join("");
