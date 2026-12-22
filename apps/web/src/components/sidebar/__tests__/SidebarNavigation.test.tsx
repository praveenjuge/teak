import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act, createRef } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TestRouter, testRouter } = await import("@/__tests__/helpers/router");
const { SidebarProvider, SidebarMenuButton } = await import(
  "@/components/ui/sidebar"
);

test("the collapsed rail forwards refs to the real folder link and action button", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const router = testRouter("/");
  const anchor = createRef<HTMLAnchorElement>();
  const button = createRef<HTMLButtonElement>();
  const navigate = mock(() => undefined);
  const create = mock(() => undefined);
  try {
    await act(() =>
      root.render(
        <TestRouter router={router}>
          <SidebarProvider defaultOpen={false}>
            <SidebarMenuButton
              href="/folders/travel"
              onClick={navigate}
              ref={anchor}
              tooltip={{ label: "Travel", note: "12" }}
            >
              Travel
            </SidebarMenuButton>
            <SidebarMenuButton
              onClick={create}
              ref={button}
              tooltip={{ label: "New folder" }}
            >
              New folder
            </SidebarMenuButton>
          </SidebarProvider>
        </TestRouter>
      )
    );
    expect(anchor.current).toBeInstanceOf(HTMLAnchorElement);
    expect(anchor.current?.getAttribute("href")).toBe("/folders/travel");
    expect(button.current).toBeInstanceOf(HTMLButtonElement);
    expect(button.current?.type).toBe("button");
    await act(() => button.current?.click());
    expect(create).toHaveBeenCalledTimes(1);
    expect(router.history.location.pathname).toBe("/");
    await act(() => anchor.current?.click());
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(router.history.location.pathname).toBe("/folders/travel");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});
