import { afterEach, beforeEach, expect, mock, setSystemTime } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import { refused } from "@/__tests__/helpers/v1Refusal";
import type { TagOperationView } from "@/lib/tags";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

interface Summary {
  isComplete: boolean;
  items: { count: number; label?: string; name: string }[];
}
let summary: Summary | null | undefined;
const write = mock((): Effect.Effect<unknown, Error> => Effect.succeed(null));

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();

const toast = {
  error: mock(
    (_title: string, _options?: { action?: { onClick: () => void } }) =>
      undefined
  ),
  loading: mock(),
  success: mock(),
};
mock.module("@/components/ui/toast", () => ({ toast }));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { testRouter } = await import("@/__tests__/helpers/router");
const { routerAtom } = await import("@/lib/routerAtom");
const { TAG_OPERATION_OVERLAY_MS } = await import("@/lib/tags");
const { TagsScreen } = await import("../TagsScreen");

let root: Page | undefined;

const settle = () => transport.settle();

let router: ReturnType<typeof testRouter>;

const render = Effect.fnUntraced(function* (url = "/tags") {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  router = testRouter(url);
  transport.client.registry.set(routerAtom, router.router);
  if (summary !== undefined) {
    transport.seed("getTagSummary", { summary });
  }
  yield* act(() => root?.show(draw(TagsScreen, {})));
  yield* act(settle);
});

const operation = (
  overrides: Partial<TagOperationView> = {}
): TagOperationView => ({
  id: "op1",
  kind: "rename",
  from: "design",
  to: "Design Systems",
  status: "running",
  total: 300,
  processed: 120,
  changed: 120,
  error: null,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  completedAt: null,
  ...overrides,
});
const tags = (...names: string[]) => ({
  isComplete: true,
  items: names.map((name, index) => ({ name, count: names.length - index })),
});
const names = () =>
  [...document.querySelectorAll("li a")].map(
    (link) => link.querySelector('[dir="auto"]')?.textContent
  );
beforeEach(() => {
  transport.reset();
  transport.onCall(() => write());
  transport.seed("getLatestTagOperation", { operation: null });
  summary = undefined;
  write.mockClear();
  for (const said of Object.values(toast)) {
    said.mockClear();
  }
});

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      setSystemTime();
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);

it.live(
  "a finished change stops adjusting the tag list once its time is up",
  () =>
    Effect.gen(function* () {
      // The clock stands still until the overlay's time is up, so a slow render
      // can't use up the 40 ms it has left.
      const start = Date.now();
      setSystemTime(start);
      summary = tags("design");
      transport.seed("getLatestTagOperation", {
        operation: operation({
          id: "op-done",
          status: "completed",
          completedAt: start - TAG_OPERATION_OVERLAY_MS + 40,
        }),
      });
      yield* render();
      expect(names()).toEqual(["Design Systems"]);
      setSystemTime(start + 41);
      yield* act(() => Effect.sleep(120));
      expect(names()).toEqual(["design"]);
    })
);

it.live(
  "Retry on a rename that got part way merges the rest into the new name",
  () =>
    Effect.gen(function* () {
      summary = tags("design");
      transport.seed("getLatestTagOperation", {
        operation: operation({ id: "op-part" }),
      });
      transport.seed(
        "getTagOperation",
        operation({ id: "op-part", status: "failed" })
      );
      write.mockImplementationOnce(() =>
        Effect.fail(refused({ code: "TAG_EXISTS", message: "exists" }))
      );
      write.mockImplementationOnce(() =>
        Effect.succeed(operation({ id: "op2", kind: "merge" }))
      );
      yield* render();
      expect(toast.error).toHaveBeenCalledTimes(1);
      yield* act(() =>
        Effect.gen(function* () {
          toast.error.mock.calls[0]?.[1]?.action?.onClick();
          yield* settle();
        })
      );
      expect(transport.calls.map(({ args, path }) => [path, args])).toEqual([
        ["renameTag", { body: { from: "design", to: "Design Systems" } }],
        ["mergeTags", { body: { from: "design", into: "Design Systems" } }],
      ]);
    })
);
