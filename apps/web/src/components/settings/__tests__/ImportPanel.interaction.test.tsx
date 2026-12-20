import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { dataQueries } = await import("@/lib/queries/data");
const { ImportPanel } = await import("../ImportPanel");
afterAll(() => GlobalRegistrator.unregister());

test("a chosen file waits for confirmation and can be selected again after cancel", async () => {
  transport.client.setQueryData(dataQueries.latestImport().queryKey, {
    import: null,
  });
  const view = (
    <transport.Provider>
      <ImportPanel />
    </transport.Provider>
  );
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(view);
  const button = (label: string) => {
    const result = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === label
    );
    if (!result) {
      throw new Error(`Missing ${label} in ${container.textContent}`);
    }
    return result;
  };
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(() => {
    root = hydrateRoot(container, view);
  });
  try {
    const file = new File(["example"], "<example>.html", { type: "text/html" });
    for (let attempt = 0; attempt < 2; attempt++) {
      const input =
        container.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) {
        throw new Error("Expected the import file picker");
      }
      const show = mock(() => undefined);
      input.showPicker = show;
      await act(() => button("Choose file").click());
      expect(show).toHaveBeenCalledTimes(1);
      Object.defineProperty(input, "files", { value: [file] });
      await act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(container.textContent).toContain(file.name);
      expect(button("Start import").disabled).toBe(false);
      await act(() => button("Cancel").click());
      expect(container.textContent).not.toContain(file.name);
    }
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { files: [file], types: ["Files"] },
    });
    await act(() => {
      button("Choose file").dispatchEvent(drop);
    });
    expect(drop.defaultPrevented).toBe(true);
    expect(container.textContent).toContain(file.name);
    expect(button("Start import").disabled).toBe(false);
  } finally {
    await act(() => root?.unmount());
    container.remove();
  }
});
