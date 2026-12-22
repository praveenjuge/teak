import { Effect, Schema, Stream } from "effect";
import * as Mount from "effect/ui/Mount";
import { observeMutations } from "./scoped";

/**
 * Names the tab after something only the page knows once it has loaded, such
 * as a link that's gone; null leaves the title the route set. The route can
 * write its own title later than this, so the name is put back while the
 * element is on the page.
 */
export const TabTitle = Mount.makeStream(
  "TabTitle",
  { args: { title: Schema.NullOr(Schema.String) } },
  (_node: Element, first, changes) =>
    Stream.unwrap(
      Effect.gen(function* () {
        let held: string | null = null;
        const apply = () => {
          if (held !== null && document.title !== held) {
            document.title = held;
          }
        };
        yield* observeMutations(document.head, apply, {
          characterData: true,
          childList: true,
          subtree: true,
        });
        return Stream.concat(Stream.succeed(first), changes).pipe(
          Stream.tap(({ title }) =>
            Effect.sync(() => {
              held = title;
              apply();
            })
          ),
          Stream.drain
        );
      })
    )
);
