import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { makeGridFocus } = await import("../gridFocus");

const show = (...ids: string[]) => {
  document.body.innerHTML = `<div data-slot="card-grid">${ids
    .map((id) => `<div data-card-id="${id}" tabindex="-1"></div>`)
    .join("")}</div>`;
};
const focused = () => (document.activeElement as HTMLElement).dataset.cardId;
afterEach(() => document.body.replaceChildren());

test("a closed card hands the focus back only when the grid opened it", () => {
  const focus = makeGridFocus();
  show("a", "b");
  focus.shows(["a", "b"]);
  expect(focus.returnTo("a")).toBe(false);
  focus.opened();
  expect(focus.returnTo("b")).toBe(true);
  expect(focused()).toBe("b");
  expect(focus.returnTo("b")).toBe(false);
});

test("the nearest card takes the focus when the open one went", () => {
  const focus = makeGridFocus();
  focus.shows(["a", "b", "c"]);
  focus.opened();
  show("a", "c");
  focus.shows(["a", "c"]);
  focus.shows(["a", "c"]);
  expect(focus.returnTo("b")).toBe(true);
  expect(focused()).toBe("c");
});

test("a card that went is still placed once the list changed again", () => {
  const focus = makeGridFocus();
  focus.shows(["a", "b", "c"]);
  focus.opened();
  focus.shows(["a", "c"]);
  show("new", "a", "c");
  focus.shows(["new", "a", "c"]);
  expect(focus.returnTo("b")).toBe(true);
  expect(focused()).toBe("c");
});

test("a card pinned while it was open takes the focus in its row", () => {
  const focus = makeGridFocus();
  focus.shows(["a", "b"]);
  focus.opened();
  show("a");
  const row = document.createElement("div");
  row.innerHTML = '<div data-card-id="b" tabindex="-1"></div>';
  document.body.prepend(row);
  focus.shows(["a"]);
  expect(focus.returnTo("b")).toBe(true);
  expect(focused()).toBe("b");
});
