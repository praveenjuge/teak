import { afterAll, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

GlobalRegistrator.register({ url: "http://localhost:3000" });
const { hasMark } = await import("../note/edits");
const { attach, caretAt, closeAfterEach } = await import("./attachEditor");
closeAfterEach();
afterAll(() => GlobalRegistrator.unregister());
it.live(
  "format controls track marks, hold the original selection during a link edit and clean up on unmount",
  () =>
    Effect.gen(function* () {
      const {
        close,
        editor,
        element: host,
      } = attach({
        value: "First Second",
      });
      const container = document.body;
      editor.focus();
      caretAt(editor, "|First", "First|");
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      const bold = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Bold"]'
      );
      if (!bold) {
        throw new Error("Missing Bold");
      }
      expect(bold.getAttribute("aria-pressed")).toBe("false");
      bold.click();
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(hasMark(editor.state(), "bold")).toBe(true);
      expect(bold.getAttribute("aria-pressed")).toBe("true");
      editor.dom.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        })
      );
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      const field = host.querySelector("input");
      if (!field) {
        throw new Error("Missing URL input");
      }
      expect(document.activeElement).toBe(field);
      const enter = (url: string) => {
        field.value = url;
        field.dispatchEvent(new InputEvent("input", { bubbles: true }));
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
          })
        );
      };
      enter("javascript:alert(1)");
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(field.getAttribute("aria-invalid")).toBe("true");
      caretAt(editor, "|Second", "Second|");
      enter("https://example.com");
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(host.querySelector("a")?.textContent).toBe("First");
      expect(host.querySelector("a")?.getAttribute("href")).toBe(
        "https://example.com"
      );

      // Escape before the field has the focus still belongs to the link editor.
      const key = (init: KeyboardEventInit) => {
        const event = new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        editor.dom.dispatchEvent(event);
        return event;
      };
      let reachedDialog = false;
      container.addEventListener("keydown", (event) => {
        reachedDialog ||= event.key === "Escape";
      });
      caretAt(editor, "|Second", "Second|");
      key({ ctrlKey: true, key: "k" });
      expect(key({ key: "Escape" }).defaultPrevented).toBe(true);
      expect(reachedDialog).toBe(false);
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(host.querySelector("input")).toBeNull();
      key({ key: "Escape" });
      expect(reachedDialog).toBe(true);
      close();
      expect(host.querySelector("[role=toolbar]")).toBeNull();
    })
);

it.live("a menu shown after its editor left the page opens nothing", () =>
  Effect.gen(function* () {
    const { editor, element: container } = attach({ value: "First Second" });
    // Browsers refuse a popover outside the document; happy-dom has none.
    const open = new WeakSet<HTMLElement>();
    const original = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "showPopover"
    );
    const matches = HTMLElement.prototype.matches;
    let refused = 0;
    let opened = 0;
    HTMLElement.prototype.showPopover = function (this: HTMLElement) {
      if (!this.isConnected) {
        refused += 1;
        throw new Error("Invalid on disconnected popover elements.");
      }
      opened += 1;
      open.add(this);
    };
    HTMLElement.prototype.hidePopover = function (this: HTMLElement) {
      open.delete(this);
    };
    HTMLElement.prototype.matches = function (
      this: HTMLElement,
      selector: string
    ) {
      return selector === ":popover-open"
        ? open.has(this)
        : matches.call(this, selector);
    };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        HTMLElement.prototype.matches = matches;
        Reflect.deleteProperty(HTMLElement.prototype, "hidePopover");
        if (original) {
          Object.defineProperty(HTMLElement.prototype, "showPopover", original);
        } else {
          Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
        }
      })
    );
    yield* Effect.promise(() => window.happyDOM.waitUntilComplete());

    container.remove();
    caretAt(editor, "|First", "First|");
    yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
    expect({ opened, refused }).toEqual({ opened: 0, refused: 0 });

    // Back on the page, the menu's next move opens it.
    document.body.append(container);
    editor.focus();
    caretAt(editor, "|First", "Firs|t");
    yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
    expect({ opened, refused }).toEqual({ opened: 1, refused: 0 });
  })
);
