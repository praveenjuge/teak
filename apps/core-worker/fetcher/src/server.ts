import photonWasm from "@cf-wasm/photon/photon.wasm" with { type: "file" };
import { createFetcherHandler } from "./handler";
import { pinnedFetch, systemDnsResolver } from "./pinnedFetch";
import { FETCHER_PORT } from "./protocol";
import { createPhotonResizer } from "./resizeImage";
import { serveFetcher } from "./serve";

// `bun build --compile` embeds the module; at run time this is its path in
// the binary's own file system.
const resizeImage = createPhotonResizer(await Bun.file(photonWasm).bytes());

const handle = createFetcherHandler({
  pinnedFetch,
  resizeImage,
  resolveDns: systemDnsResolver,
});

const server = serveFetcher(handle, Number(process.env.PORT) || FETCHER_PORT);

console.log(`fetcher listening on ${server.port}`);
