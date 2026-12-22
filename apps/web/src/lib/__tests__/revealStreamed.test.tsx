import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Suspense, use } from "react";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { renderToReadableStream } = await import("react-dom/server.edge");
const { revealStreamed } = await import("../revealStreamed");
afterAll(() => GlobalRegistrator.unregister());

// Runs React's own script, so an upgrade that renames its queue fails here.
test("shows a streamed piece without React's wait, once", async () => {
  let answer: (text: string) => void = () => undefined;
  const late = new Promise<string>((resolve) => {
    answer = resolve;
  });
  const Late = () => <p id="late">{use(late)}</p>;
  const stream = await renderToReadableStream(
    <main>
      <Suspense fallback={<i>Loading</i>}>
        <Late />
      </Suspense>
    </main>
  );
  answer("here");
  document.body.innerHTML = await new Response(stream).text();
  const scripts = [...document.querySelectorAll("script")].map(
    ({ textContent }) => textContent ?? ""
  );
  const page: { $RB?: Element[]; $RV?: unknown } = {};
  let later: () => void = () => undefined;
  // The script's names stay in `page` rather than on the test's window.
  new Function(
    "page",
    "requestAnimationFrame",
    `with (page) { ${scripts.join(";").replace(/\$(RB|RV|RC|RT)=/g, "page.$$$1=")} }`
  )(page, (run: () => void) => {
    later = run;
  });
  expect(document.querySelector("main #late")).toBeNull();

  revealStreamed(page);
  expect(document.querySelector("main #late")?.textContent).toBe("here");
  later();
  expect(document.querySelectorAll("#late")).toHaveLength(1);
});

test("does nothing where nothing was streamed", () => {
  expect(() => revealStreamed({})).not.toThrow();
});
