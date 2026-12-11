import {
  afterEach,
  beforeEach,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";
import { refused } from "@/__tests__/helpers/v1Refusal";
import type { TagOperationView } from "../../lib/tags";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const startMutation = mock(
  async (_input: unknown): Promise<TagOperationView | undefined> => undefined
);
const toastError = mock(
  (_title: string, _options?: { action?: { onClick: () => void } }) => undefined
);

// The real hooks, over a fake app API: starting a change goes to
// `startMutation`.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();

mock.module("@/components/ui/toast", () => ({
  toast: {
    error: toastError,
    loading: () => undefined,
    success: () => undefined,
  },
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useTagOperations } = await import("../useTagOperations");
const { TAG_OPERATION_OVERLAY_MS } = await import("../../lib/tags");

let root: Root | undefined;
let hook: ReturnType<typeof useTagOperations>;

function Harness() {
  hook = useTagOperations();
  return null;
}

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

const render = async () => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(
      <transport.Provider>
        <Harness />
      </transport.Provider>
    )
  );
  await act(transport.settle);
  // A running change is followed once it shows, and read on its own.
  await act(transport.settle);
};

beforeEach(() => {
  transport.reset();
  transport.onCall((call) => startMutation({ [call.path]: call.args }));
  transport.seed("getLatestTagOperation", { operation: null });
  transport.seed("getTagOperation", null);
  startMutation.mockReset();
  toastError.mockReset();
});

afterEach(async () => {
  setSystemTime();
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

test("a finished change stops adjusting the tag list once its time is up", async () => {
  // The clock stands still until the overlay's time is up, so a slow render
  // can't use up the 40 ms it has left.
  const start = Date.now();
  setSystemTime(start);
  transport.seed("getLatestTagOperation", {
    operation: operation({
      status: "completed",
      completedAt: start - TAG_OPERATION_OVERLAY_MS + 40,
    }),
  });
  await render();
  expect(hook.latest?.id).toBe("op1");

  setSystemTime(start + 41);
  await act(() => new Promise((resolve) => setTimeout(resolve, 120)));
  expect(hook.latest).toBeNull();
});

test("Retry on a rename that got part way merges the rest into the new name", async () => {
  transport.seed("getLatestTagOperation", { operation: operation() });
  transport.seed("getTagOperation", operation({ status: "failed" }));
  startMutation.mockImplementationOnce(() => {
    throw refused({ code: "TAG_EXISTS", message: "exists" });
  });
  startMutation.mockImplementationOnce(async () =>
    operation({ id: "op2", kind: "merge" })
  );
  await render();

  const retry = toastError.mock.calls.at(-1)?.[1]?.action?.onClick;
  expect(retry).toBeDefined();
  await act(async () => {
    retry?.();
    await Promise.resolve();
  });

  expect(startMutation.mock.calls.map(([input]) => input)).toEqual([
    { renameTag: { body: { from: "design", to: "Design Systems" } } },
    { mergeTags: { body: { from: "design", into: "Design Systems" } } },
  ]);
});
