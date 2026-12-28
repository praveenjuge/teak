import { Config, Effect } from "effect";
import { makeFetcher } from "./handler";
import { pinnedFetch, systemDnsResolver } from "./pinnedFetch";
import { FETCHER_PORT } from "./protocol";
import { resizeImage } from "./resizeImage";
import { fetcherLogger, serveFetcher } from "./serve";

const main = Effect.gen(function* () {
  const port = yield* Config.Port("PORT").pipe(
    Config.withDefault(FETCHER_PORT)
  );
  const handle = makeFetcher({
    pinnedFetch,
    resizeImage,
    resolveDns: systemDnsResolver,
  });
  const server = serveFetcher(handle, port);
  yield* Effect.logInfo(`fetcher listening on ${server.port}`);
});

await Effect.runPromise(main.pipe(Effect.provide(fetcherLogger)));
