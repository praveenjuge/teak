import { clientLists } from "@teak/shared/service/clientLists";
import { Effect } from "effect";
import { sha256Hex } from "../../services/crypto";

let built: { body: string; etag: string } | undefined;

/** The client lists as they are served: the same bytes until the next deploy. */
export const clientListsDocument = Effect.suspend(() => {
  if (built) {
    return Effect.succeed(built);
  }
  const lists = JSON.stringify(clientLists());
  return Effect.map(sha256Hex(lists), (hash) => {
    const version = hash.slice(0, 16);
    built = {
      body: `{"version":"${version}",${lists.slice(1)}`,
      etag: `"${version}"`,
    };
    return built;
  });
});
