import { configure } from "@workos/authkit-session";
import { ConfigProvider, Effect } from "effect";
import { type WorkosWebConfig, workosWebConfig } from "@/lib/workos-config";

let configured: WorkosWebConfig | undefined;

/**
 * Checks Teak's sign-in settings and hands them to AuthKit, once. AuthKit
 * reads its other settings (`WORKOS_CLIENT_ID`, `WORKOS_COOKIE_PASSWORD`, and
 * the emulator's `WORKOS_API_*` on the end-to-end stack) from the Worker's
 * env; the callback comes from `VITE_PUBLIC_WORKOS_REDIRECT_URI`, already
 * checked here. Fails when sign-in isn't configured.
 */
export const configureWorkos = Effect.suspend(() =>
  configured
    ? Effect.succeed(configured)
    : workosWebConfig.pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv({ env: process.env as Record<string, string> })
        ),
        Effect.tap((config) =>
          Effect.sync(() => {
            configure((key: string) =>
              key === "WORKOS_REDIRECT_URI"
                ? config.redirectUri
                : process.env[key]
            );
            configured = config;
          })
        )
      )
);

/** `configureWorkos` where a request only gets once sign-in is configured. */
export const configuredWorkos = Effect.orDie(configureWorkos);
