import photonWasm from "@cf-wasm/photon/photon.wasm" with { type: "file" };
import { Config, Effect } from "effect";
import { makeFetcher } from "./handler";
import { pinnedFetch, systemDnsResolver } from "./pinnedFetch";
import { FETCHER_PORT } from "./protocol";
import { createPhotonResizer } from "./resizeImage";
import { fetcherLogger, serveFetcher } from "./serve";

const main = Effect.gen(function* () {
  const port = yield* Config.Port("PORT").pipe(
    Config.withDefault(FETCHER_PORT)
  );
  // `bun build --compile` embeds the module; at run time this is its path in
  // the binary's own file system.
  const wasm = yield* Effect.promise(() => Bun.file(photonWasm).bytes());
  const handle = makeFetcher({
    pinnedFetch,
    resizeImage: createPhotonResizer(wasm),
    resolveDns: systemDnsResolver,
  });
  const server = serveFetcher(handle, port);
  yield* Effect.logInfo(`fetcher listening on ${server.port}`);
});

await Effect.runPromise(main.pipe(Effect.provide(fetcherLogger)));
