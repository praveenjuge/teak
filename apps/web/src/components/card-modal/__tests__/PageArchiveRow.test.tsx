import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageArchiveRow } = await import("../PageArchiveRow");

test("a refreshed archive replaces its focused failure explanation with the new status", async () => {
  const host = document.body.appendChild(document.createElement("dl"));
  const root = createRoot(host);
  const render = (stage: { status: string; error?: string }) => {
    const card = {
      type: "link",
      processingStatus: { archive: stage },
    } as ClientCard;
    return act(() => root.render(<PageArchiveRow card={card} />));
  };
  try {
    await render({ status: "failed", error: "page_gone" });
    const trigger = host.querySelector("button");
    expect(trigger?.getAttribute("aria-label")).toBe(
      "The page no longer exists"
    );
    await act(() => trigger?.focus());
    expect(trigger?.hasAttribute("data-popup-open")).toBe(true);
    await render({ status: "in_progress" });
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
    expect(host.querySelector("dd")?.textContent).toBe("Saving a copy…");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});
