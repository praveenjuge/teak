import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { CardLinkTarget } from "../types";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { Editor } = await import("@tiptap/core");
const { documentExtensions } = await import("../markdownDocument");
const { useCardLinkPill } = await import("../CardLinkPill");
afterAll(() => GlobalRegistrator.unregister());

test("link pills refresh, select and open without changing saved title, then disconnect when removed", async () => {
  const target: CardLinkTarget = {
    id: "example",
    title: "Updated",
    type: "image",
    missing: false,
  };
  const open = mock((_id: string) => undefined);
  let node: ReturnType<typeof useCardLinkPill> | undefined;
  function Host({ link }: { link?: CardLinkTarget }) {
    node = useCardLinkPill({
      onOpenCard: open,
      targets: link ? new Map([[link.id, link]]) : undefined,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(() => root.render(<Host />));
  if (!node) {
    throw new Error("No card link node");
  }
  const element = document.body.appendChild(document.createElement("div"));
  const editor = new Editor({
    element,
    extensions: documentExtensions({ cardLinkNode: node }),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "cardLink",
              attrs: { cardId: target.id, title: "Original" },
            },
          ],
        },
      ],
    },
  });
  const pill = element.querySelector("[data-card-link-pill]");
  if (!pill) {
    throw new Error("Missing card link pill");
  }
  expect(pill.textContent).toBe("Original");
  const doc = editor.state.doc;
  await act(() => root.render(<Host link={{ ...target, missing: true }} />));
  expect(pill.hasAttribute("data-missing")).toBe(true);
  expect(pill.querySelector("a")).toBeNull();
  await act(() => root.render(<Host link={target} />));
  expect(pill.textContent).toBe("Updated");
  expect(editor.state.doc).toBe(doc);
  const link = pill.querySelector("a");
  if (!link) {
    throw new Error("Expected navigable card link");
  }
  editor.commands.setNodeSelection(1);
  await window.happyDOM.waitUntilComplete();
  expect(link.classList.contains("ring-2")).toBe(true);
  link.click();
  expect(open).toHaveBeenCalledWith(target.id);
  editor.commands.clearContent();
  await window.happyDOM.waitUntilComplete();
  expect(element.querySelector("[data-card-link-pill]")).toBeNull();
  link.click();
  expect(open).toHaveBeenCalledTimes(1);
  editor.destroy();
  await act(() => root.unmount());
  element.remove();
});
