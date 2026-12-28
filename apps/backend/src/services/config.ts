import {
  Config,
  ConfigProvider,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
} from "effect";

// The Worker's settings as typed Effect `Config`. Cloudflare hands a Worker its
// vars and secrets on `env` with its bindings, so the provider reads the
// string-valued entries of the request's `env` (an empty string counts as
// unset). Secrets load as `Redacted`, so a log line or error report shows
// `<redacted>`; read one with `Redacted.value` where it is sent.

const flag = (name: string): Config.Config<boolean> =>
  Config.String(name).pipe(
    Config.map((value) => value.trim().toLowerCase() === "true"),
    Config.withDefault(false)
  );

const secret = (
  name: string
): Config.Config<Option.Option<Redacted.Redacted>> =>
  Config.option(Config.Redacted(name));

const text = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name));

export const settings = {
  aiPaused: flag("AI_PAUSED"),
  appStoreConnectWebhookSecret: secret("APP_STORE_CONNECT_WEBHOOK_SECRET"),
  billingDisabled: flag("BILLING_DISABLED"),
  devDeployment: flag("TEAK_DEV_DEPLOYMENT"),
  filesBase: text("FILES_BASE"),
  filesSigningSecret: secret("FILES_SIGNING_SECRET"),
  githubReleaseDispatchToken: secret("GITHUB_RELEASE_DISPATCH_TOKEN"),
  polarAccessToken: secret("POLAR_ACCESS_TOKEN"),
  polarWebhookSecret: secret("POLAR_WEBHOOK_SECRET"),
  posthogInternalAccounts: Config.String("POSTHOG_INTERNAL_ACCOUNTS").pipe(
    Config.map((value) =>
      value
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean)
    ),
    Config.withDefault([] as string[])
  ),
  posthogPersonDeletionApiKey: secret("POSTHOG_PERSON_DELETION_API_KEY"),
  posthogProjectId: text("POSTHOG_PROJECT_ID"),
  posthogProjectToken: secret("POSTHOG_PROJECT_TOKEN"),
  signupsPaused: flag("SIGNUPS_PAUSED"),
  teakApiAdminToken: secret("TEAK_API_ADMIN_TOKEN"),
  workosApiKey: secret("WORKOS_API_KEY"),
} as const;

type Settings = typeof settings;

export type TeakConfigShape = {
  readonly [Key in keyof Settings]: Settings[Key] extends Config.Config<infer A>
    ? A
    : never;
};

const stringEntries = (env: object): Record<string, string> => {
  const entries: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") {
      entries[key] = value;
    }
  }
  return entries;
};

const providers = new WeakMap<object, ConfigProvider.ConfigProvider>();

export const envConfigProvider = (
  env: object
): ConfigProvider.ConfigProvider => {
  let provider = providers.get(env);
  if (!provider) {
    provider = ConfigProvider.fromEnvRecord(stringEntries(env));
    providers.set(env, provider);
  }
  return provider;
};

export const configProviderLayer = (env: object): Layer.Layer<never> =>
  ConfigProvider.layer(envConfigProvider(env));

/**
 * One setting from `env`, for code that isn't on Effect yet. The settings
 * here never fail: a bad or missing value reads as unset or off.
 */
export const readSetting = <A>(env: object, config: Config.Config<A>): A =>
  Effect.runSync(config.parse(envConfigProvider(env)));

export const readSecret = (
  env: object,
  config: Config.Config<Option.Option<Redacted.Redacted>>
): string | undefined =>
  Option.getOrUndefined(Option.map(readSetting(env, config), Redacted.value));

export const readText = (
  env: object,
  config: Config.Config<Option.Option<string>>
): string | undefined => Option.getOrUndefined(readSetting(env, config));

export class TeakConfig extends Context.Service<TeakConfig, TeakConfigShape>()(
  "teak/TeakConfig"
) {
  static readonly config: Config.Config<TeakConfigShape> = Config.all(settings);

  static readonly layerFromEnv = (env: object): Layer.Layer<TeakConfig> =>
    Layer.effect(
      TeakConfig,
      TeakConfig.config.parse(envConfigProvider(env))
    ).pipe(Layer.orDie);

  static readonly layer: Layer.Layer<TeakConfig, Config.ConfigError> =
    Layer.effect(TeakConfig, TeakConfig.config);
}
