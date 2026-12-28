import { Effect } from "effect";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { MarkdownEditor } from "../MarkdownEditor";
import type { CardLinkSuggestion } from "../types";
import { runInScope } from "@/lib/scoped";

/**
 * The note editor on a page of its own, with no backend: what the test list
 * (`e2e/src/editor`) drives. The owner hands every edit back, as the app does.
 */

const CARDS: CardLinkSuggestion[] = [
  {
    id: "k17a8m9x2p3q4r5s6t7u8v9w0y1z2a3b",
    title: "Garden plan",
    type: "text",
  },
  { id: "k27a8m9x2p3q4r5s6t7u8v9w0y1z2a3b", title: "Trip ideas", type: "link" },
];

export interface OpenOptions {
  readonly cardLinks?: boolean;
  readonly disabled?: boolean;
}

const root = document.createElement("main");
document.body.append(root);
let close: (() => void) | undefined;
let update: ((value: string) => void) | undefined;
let value = "";
let told: string[] = [];

const open = (note: string, { cardLinks, disabled }: OpenOptions = {}) => {
  close?.();
  document.getSelection()?.removeAllRanges();
  value = note;
  told = [];
  const host = document.createElement("div");
  root.replaceChildren(host);
  const props = () => ({
    autoFocus: false,
    blurOnEscape: false,
    cardLinks: cardLinks
      ? {
          onOpenCard: (id: string) => told.push(`open ${id}`),
          search: (query: string) =>
            Effect.succeed(
              CARDS.filter(({ title }) =>
                title.toLowerCase().includes(query.toLowerCase())
              )
            ),
        }
      : undefined,
    disabled: disabled ?? false,
    takesFiles: true,
    takesFullScreen: true,
    takesSave: true,
    value,
    variant: "document" as const,
  });
  close = runInScope(
    Effect.gen(function* () {
      const mounted = yield* BrowserHost.mountEffect(
        MarkdownEditor,
        props(),
        host,
        {
          head: false,
          onEmit: (event) => {
            if (event._tag === "Changed") {
              value = event.markdown;
              mounted.setProps(props());
            } else {
              told.push(event._tag);
            }
          },
        }
      );
      update = (next) => {
        value = next;
        mounted.setProps(props());
      };
    }).pipe(
      Effect.provideService(AtomRegistry.AtomRegistry, AtomRegistry.make())
    )
  );
};

const page = {
  /** Firefox leaves a made event's clipboard empty, so it goes in by hand. */
  clipboardEvent: (type: string, data: DataTransfer) =>
    Object.defineProperty(
      new ClipboardEvent(type, { bubbles: true, cancelable: true }),
      "clipboardData",
      { value: data }
    ),
  open,
  /** The note as saved by now, and what else the editor asked for. */
  read: () => ({ told, value }),
  /** The note, changed on another device. */
  sync: (next: string) => update?.(next),
};

Object.assign(window, { teakEditor: page });
