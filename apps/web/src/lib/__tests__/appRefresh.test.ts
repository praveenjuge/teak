import { expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  makeAppStore,
  refreshLiveQueries,
  setLiveLibrary,
} from "../appQueryClient";
import { queryOptions } from "../appStore/store";

it.live(
  "favorite settlement and the vault's notification refresh the card list once",
  () =>
    Effect.gen(function* () {
      const store = yield* makeAppStore();
      let cardReads = 0;
      let profileReads = 0;
      const cards = queryOptions({
        queryKey: ["app", "listLibraryCards"],
        queryFn: () => Effect.sync(() => ++cardReads),
      });
      const profile = queryOptions({
        queryKey: ["app", "getMe"],
        queryFn: () => Effect.sync(() => ++profileReads),
      });
      const stopCards = store.observe(store.entry(cards.queryKey, cards));
      const stopProfile = store.observe(store.entry(profile.queryKey, profile));
      yield* store.ensureQueryData(cards);
      yield* store.ensureQueryData(profile);
      setLiveLibrary(store, true);
      const meta = { invalidates: "card-state" };
      store.writeStarted(meta);
      yield* store.writeSettled(meta);
      yield* refreshLiveQueries(
        store,
        ({ queryKey }) => queryKey[1] === "listLibraryCards"
      );
      yield* Effect.sleep(150);
      expect(store.getQueryData(cards.queryKey)).toBe(2);
      expect(store.getQueryData(profile.queryKey)).toBe(1);
      stopCards();
      stopProfile();
    })
);
