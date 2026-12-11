import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const toastSuccess = mock();
const toastError = mock();
const realSonner = await import("@/components/ui/toast");
mock.module("@/components/ui/toast", () => ({
  ...realSonner,
  toast: { error: toastError, success: toastSuccess },
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { InboundEmailSection: InboundEmailPanel } = await import(
  "../InboundEmailPanel"
);

type PanelProps = Parameters<typeof InboundEmailPanel>[0];

const ADDRESS = "save@in.teakvault.com";
const on = {
  address: ADDRESS,
  enabled: true,
  lastReceivedAt: null,
  sender: "ada@example.com",
  senderVerified: true,
};

let root: Root | undefined;
let writeText: ReturnType<typeof mock>;

beforeEach(() => {
  writeText = mock(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  toastSuccess.mockClear();
  toastError.mockClear();
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const render = async (props: Partial<PanelProps>) => {
  const handlers = {
    onDisable: mock(() => Effect.void),
    onEnable: mock(() => Effect.void),
  };
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(<InboundEmailPanel {...handlers} state={on} {...props} />)
  );
  return { container, ...handlers };
};

const emailSwitch = (container: HTMLElement) => {
  const found = container.querySelector<HTMLButtonElement>('[role="switch"]');
  if (!found) {
    throw new Error("No Save by email switch");
  }
  return found;
};

const click = (element: HTMLElement) =>
  act(async () => {
    element.click();
    await Promise.resolve();
  });

describe("InboundEmailPanel", () => {
  test("off: the switch turns it on once, however often it's clicked", async () => {
    let resolve: () => void = () => undefined;
    const onEnable = mock(() =>
      Effect.callback<void>((resume) => {
        resolve = () => resume(Effect.void);
      })
    );
    const { container } = await render({
      onEnable,
      state: { ...on, enabled: false },
    });
    expect(container.textContent).not.toContain(ADDRESS);
    expect(emailSwitch(container).getAttribute("aria-checked")).toBe("false");
    expect(emailSwitch(container).getAttribute("aria-label")).toBe(
      "Save by email"
    );

    await click(emailSwitch(container));
    await click(emailSwitch(container));
    expect(onEnable).toHaveBeenCalledTimes(1);
    expect(emailSwitch(container).disabled).toBe(true);
    await act(async () => {
      resolve();
      await Promise.resolve();
    });
    expect(emailSwitch(container).disabled).toBe(false);
  });

  test("off with an unverified sign-in email: says to verify it, and the switch is disabled", async () => {
    const onEnable = mock(() => Effect.void);
    const { container } = await render({
      onEnable,
      state: { ...on, enabled: false, senderVerified: false },
    });
    expect(container.textContent).toContain(
      "Verify your sign-in email, ada@example.com, to turn this on."
    );
    expect(emailSwitch(container).disabled).toBe(true);
    await click(emailSwitch(container));
    expect(onEnable).not.toHaveBeenCalled();
  });

  test("on with an unverified sign-in email: says mail isn't saved, and the switch still turns it off", async () => {
    const { container, onDisable } = await render({
      state: { ...on, senderVerified: false },
    });
    expect(container.textContent).toContain(
      "Mail isn't saved until you verify your sign-in email, ada@example.com."
    );
    expect(container.textContent).not.toContain("Send from");
    await click(emailSwitch(container));
    expect(onDisable).toHaveBeenCalledTimes(1);
  });
});
