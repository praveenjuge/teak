import { Console, Effect } from "effect";
import { createPinnedFetch } from "./pinnedFetch";

const [url = "", address = "", caPath] = process.argv.slice(2);
await Effect.runPromise(
  Effect.gen(function* () {
    const ca = caPath
      ? yield* Effect.promise(() => Bun.file(caPath).text())
      : undefined;
    const answer = yield* Effect.tryPromise(() =>
      createPinnedFetch(ca ? { ca } : {})(url, [address], {})
    ).pipe(
      Effect.match({
        onSuccess: (response) => String(response.status),
        onFailure: () => "rejected",
      })
    );
    yield* Console.log(answer);
  })
);
