/**
 * teak-api's bindings (worker-configuration.d.ts, from wrangler.jsonc), as
 * every run has them: local runs set their own WorkOS client, and may have no
 * Core Worker to bind.
 */
export type Env = Omit<Cloudflare.Env, "CORE" | "WORKOS_CLIENT_ID"> & {
  /**
   * The Core Worker. Absent where none runs beside teak-api: `bun run dev`
   * on the shared deployment, whose Core Worker is remote.
   */
  CORE?: Fetcher;
  WORKOS_CLIENT_ID: string;
  /** Local runs only: the WorkOS emulator's origin. */
  WORKOS_API_BASE_URL?: string;
};
