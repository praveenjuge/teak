import { expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { makeAppStore } from "../appQueryClient";
import { queryOptions } from "../appStore/store";

const openKept = Effect.gen(function* () {
  const store = yield* makeAppStore();
  const reads: string[] = [];
  const read = (name: string) => {
    const options = {
      ...queryOptions({
        queryFn: () =>
          Effect.sync(() => {
            reads.push(name);
            return `${name} read`;
          }),
        queryKey: ["app", name],
      }),
      staleTimeMs: 60_000,
    };
    return store.entry(options.queryKey, options);
  };
  const entry = (name: string, data: string) => ({
    data,
    queryKey: ["app", name],
    updatedAt: 1,
  });
  const takeFresh = store.hydrateKept(
    ["cards", "folders", "tags"].map((name) => entry(name, `${name} kept`))
  );
  for (const name of ["cards", "folders", "tags"]) {
    store.observe(read(name));
  }
  const shows = (name: string) => store.getQueryData<string>(["app", name]);
  return { entry, reads, shows, store, takeFresh };
});

it.live(
  "takes the server's page over a kept one without reading it again",
  () =>
    Effect.gen(function* () {
      const { entry, reads, shows, store, takeFresh } = yield* openKept;
      yield* Effect.sleep(5);
      expect(reads).toEqual([]);

      // Changed on screen meanwhile, and missing from the server's page.
      store.setQueryData<string>(["app", "folders"], "folders changed");
      takeFresh([
        entry("cards", "cards fresh"),
        entry("folders", "folders old"),
      ]);
      expect(shows("cards")).toBe("cards fresh");
      expect(shows("folders")).toBe("folders read");
      yield* Effect.sleep(5);
      expect(reads).toEqual(["folders", "tags"]);
    })
);

it.live("reads a kept page's answers again when the server's never comes", () =>
  Effect.gen(function* () {
    const { reads, shows, takeFresh } = yield* openKept;
    takeFresh(null);
    yield* Effect.sleep(5);
    expect(reads).toEqual(["cards", "folders", "tags"]);
    expect(shows("cards")).toBe("cards read");
  })
);
