import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import type * as View from "effect/ui/View";
import { afterPaint, listen, runInScope } from "@/lib/scoped";
import {
  headerActions,
  headerBar,
  headerRow,
  headerRowWithSearch,
  headerStart,
  titleCount,
  titleRow,
  titleText,
} from "./pageHeaderStyles";

/** Whether the page is scrolled, for a header's bottom line. */
export const Scrolled = UiAtom.share(
  Atom.readable((get) => {
    if (typeof window !== "undefined") {
      const update = () => get.setSelf(window.scrollY > 4);
      // Read once the new page has painted: reading the scroll position as it
      // mounts makes the browser lay the whole page out early, inside the
      // click that opened it.
      get.addFinalizer(
        runInScope(
          listen(window, "scroll", update, { passive: true }).pipe(
            Effect.andThen(
              afterPaint.pipe(
                Effect.andThen(Effect.sync(update)),
                Effect.forkScoped
              )
            )
          )
        )
      );
    }
    return false;
  }),
  { name: "Scrolled" }
);

/** The bar at the top of a page: its title, a search and its actions. */
export const pageHeader = <M, R = never>(
  h: Html.H<M>,
  {
    actions,
    leading,
    scrolled,
    search,
    title,
  }: {
    actions?: View.Input<M, R>;
    leading?: View.Input<M, R>;
    /** `Scrolled`, from the component's `reads`. */
    scrolled: boolean;
    search?: View.Input<M, R>;
    title: View.Input<M, R>;
  }
) =>
  h.div
    .attrs({
      "data-page-header": "",
      "data-scrolled": scrolled ? "true" : undefined,
    })
    .class(headerBar)
    .children(
      h.div
        .class(headerRow, search && headerRowWithSearch)
        .children(
          h.div.class(headerStart).children(leading, title),
          search,
          h.div.class(headerActions).children(actions)
        )
    );

export const pageTitle = <M>(
  h: Html.H<M>,
  title: View.Input<M>,
  count?: View.Input<M>
) =>
  h.div
    .class(titleRow)
    .children(
      h.h1.attr("dir", "auto").class(titleText).children(title),
      count && h.span.class(titleCount).children(count)
    );
