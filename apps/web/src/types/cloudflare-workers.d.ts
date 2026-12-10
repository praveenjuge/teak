// The bindings are inferred from cloudflare.config.ts. Runtime types are left
// out: they would clash with the DOM types this client-and-server app relies
// on, so the few runtime APIs the server entry uses are declared here.
type TeakWebConfig = import("cf/config").UnwrapConfig<
  typeof import("../../cloudflare.config").default
>;

type TeakWebEnv = import("cf/config").InferEnv<
  import("cf/config").UnwrapConfig<TeakWebConfig["worker"]>
>;

declare module "cloudflare:workers" {
  export const env: TeakWebEnv;
  export function waitUntil(promise: Promise<unknown>): void;
}

interface WorkerVersionMetadata {
  readonly id: string;
  readonly tag: string;
  readonly timestamp: string;
}
