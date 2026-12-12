import photonWasm from "@cf-wasm/photon/photon.wasm" with { type: "file" };
import { Effect } from "effect";
import { makeFetcher } from "./handler";
import { pinnedFetch, systemDnsResolver } from "./pinnedFetch";
import { FETCHER_PORT } from "./protocol";
import { createPhotonResizer } from "./resizeImage";
import { serveFetcher } from "./serve";

// `bun build --compile` embeds the module; at run time this is its path in
// the binary's own file system.
const resizeImage = await Effect.runPromise(
  Effect.promise(() => Bun.file(photonWasm).bytes()).pipe(
    Effect.map(createPhotonResizer)
  )
);

const handle = makeFetcher({
  pinnedFetch,
  resizeImage,
  resolveDns: systemDnsResolver,
});

const server = serveFetcher(handle, Number(process.env.PORT) || FETCHER_PORT);

console.log(`fetcher listening on ${server.port}`);
