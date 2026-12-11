/**
 * The Apple release's macOS steps: distribution certificates in a temporary
 * keychain, provisioning profiles, the archive, the signed App Store
 * package, its checks, dSYMs for PostHog, and the handoff to the submit job.
 */
import {
  createHash,
  createPublicKey,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { ScriptFailure } from "../../lib/runtime.ts";
import {
  env,
  exec,
  execStreaming,
  optionalEnv,
  output,
  summary,
} from "../actions.ts";
import {
  APP_BUNDLE_ID,
  APP_GROUP,
  asc,
  currentPlatform,
  EXPECTED_APP_API_URL,
  EXTENSION_BUNDLE_IDS,
  type Platform,
  POSTHOG_CLI_HOST,
  POSTHOG_CLI_VERSION,
  PROJECT_PATH,
  pick,
  ROOT,
  rowsOf,
  SAFARI_EXTENSION_BUNDLE_ID,
  SCHEME_NAME,
  SETUP,
  SHARE_EXTENSION_BUNDLE_ID,
  sha256File,
  TEAM_ID,
  temp,
  WIDGETS_EXTENSION_BUNDLE_ID,
} from "./shared.ts";

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** The SHA-256 of a PEM private key's public half (SPKI, DER). */
export const privateKeyHash = (pem: string) =>
  sha256(createPublicKey(pem).export({ type: "spki", format: "der" }));

/** The SHA-256 of a DER certificate's public key (SPKI, DER). */
export const certificateKeyHash = (der: Uint8Array) =>
  sha256(
    new X509Certificate(der).publicKey.export({ type: "spki", format: "der" })
  );

/** A certificate's common name. */
export const commonName = (der: Uint8Array) =>
  new X509Certificate(der).subject
    .split("\n")
    .find((line) => line.startsWith("CN="))
    ?.slice(3);

/** Runs a throwing certificate parse; a throw answers undefined. */
const tryParse = <A>(parse: () => A) =>
  Effect.try({ try: parse, catch: () => undefined }).pipe(
    Effect.orElseSucceed(() => undefined)
  );

/** The row among asc's certificates whose key is `keyHash`'s. */
export const matchingCertificate = Effect.fn("apple.matchingCertificate")(
  function* (rows: unknown, keyHash: string) {
    for (const row of rowsOf(rows)) {
      const content = pick(row, ["attributes", "certificateContent"]);
      const id = pick(row, ["id"]);
      if (!(content && id)) {
        continue;
      }
      const der = Buffer.from(content, "base64");
      if ((yield* tryParse(() => certificateKeyHash(der))) === keyHash) {
        return { id, der };
      }
    }
  }
);

/**
 * The distribution (or installer) certificate for the team's private key:
 * the one App Store Connect has, or a new one from the key's CSR. Writes it
 * with the key as a .p12 and answers its ID and signing identity.
 */
export const ensureCertificate = Effect.fn("apple.ensureCertificate")(
  function* (
    {
      types,
      createType,
      prefix,
    }: {
      readonly types: string;
      readonly createType: string;
      readonly prefix: string;
    },
    key: { readonly path: string; readonly hash: string; readonly csr: string }
  ) {
    const fs = yield* FileSystem.FileSystem;
    const listed = yield* asc([
      "certificates",
      "list",
      "--certificate-type",
      types,
      "--paginate",
    ]);
    let found = yield* matchingCertificate(listed, key.hash);
    if (!found) {
      const created = yield* asc([
        "certificates",
        "create",
        "--certificate-type",
        createType,
        "--csr",
        key.csr,
      ]);
      const id = pick(created, ["data", "id"], ["id"]);
      const content = pick(
        created,
        ["data", "attributes", "certificateContent"],
        ["attributes", "certificateContent"]
      );
      found =
        id && content ? { id, der: Buffer.from(content, "base64") } : undefined;
    }
    if (!found) {
      return yield* new ScriptFailure({
        message: `Could not resolve the ${createType} certificate with asc.`,
      });
    }
    const der = found.der;
    const identity = yield* tryParse(() => commonName(der));
    if (!identity) {
      return yield* new ScriptFailure({
        message: `Could not resolve the ${createType} certificate identity.`,
      });
    }
    const certificate = yield* temp(`${prefix}.pem`);
    yield* fs
      .writeFileString(certificate, new X509Certificate(der).toString())
      .pipe(Effect.orDie);
    const archive = yield* temp(`${prefix}.p12`);
    yield* exec([
      "openssl",
      "pkcs12",
      "-legacy",
      "-export",
      "-inkey",
      key.path,
      "-in",
      certificate,
      "-out",
      archive,
      "-passout",
      "env:APPLE_CERTIFICATE_PASSWORD",
      "-name",
      identity,
    ]);
    return { id: found.id, identity, archive };
  }
);

/** The certificates each platform signs with. */
export const certificatesFor = (platform: Platform) =>
  platform.platform === "IOS"
    ? [
        {
          types: "IOS_DISTRIBUTION",
          createType: "IOS_DISTRIBUTION",
          prefix: "distribution",
        },
      ]
    : [
        {
          types: "DISTRIBUTION,MAC_APP_DISTRIBUTION",
          createType: "DISTRIBUTION",
          prefix: "distribution",
        },
        {
          types: "MAC_INSTALLER_DISTRIBUTION",
          createType: "MAC_INSTALLER_DISTRIBUTION",
          prefix: "installer",
        },
      ];

/** Distribution certificates from asc, imported into a temporary keychain. */
export const signing = Effect.fn("apple.signing")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* currentPlatform;
  const keyPath = yield* temp("apple-distribution-private-key.pem");
  const pem = Buffer.from(
    yield* env("APPLE_DISTRIBUTION_PRIVATE_KEY_BASE64"),
    "base64"
  ).toString("utf8");
  yield* fs.writeFileString(keyPath, pem, { mode: 0o600 }).pipe(Effect.orDie);
  const csr = yield* temp("apple-distribution.csr");
  yield* exec([
    "openssl",
    "req",
    "-new",
    "-key",
    keyPath,
    "-out",
    csr,
    "-subj",
    `/CN=Teak Apple Distribution/O=${TEAM_ID}/C=US`,
  ]);
  const hash = yield* Effect.try({
    try: () => privateKeyHash(pem),
    catch: () =>
      new ScriptFailure({
        message: "APPLE_DISTRIBUTION_PRIVATE_KEY_BASE64 isn't a PEM key.",
      }),
  });
  const archives: string[] = [];
  for (const certificate of certificatesFor(platform)) {
    const resolved = yield* ensureCertificate(certificate, {
      path: keyPath,
      hash,
      csr,
    });
    archives.push(resolved.archive);
    yield* output({
      [`${certificate.prefix}_id`]: resolved.id,
      [`${certificate.prefix}_identity`]: resolved.identity,
    });
  }

  const keychain = yield* temp("teak-apple-signing.keychain-db");
  const password = randomUUID();
  yield* Console.log(`::add-mask::${password}`);
  yield* exec(["security", "create-keychain", "-p", password, keychain]);
  yield* exec(["security", "set-keychain-settings", "-lut", "21600", keychain]);
  yield* exec(["security", "unlock-keychain", "-p", password, keychain]);
  for (const archive of archives) {
    yield* exec([
      "security",
      "import",
      archive,
      "-k",
      keychain,
      "-P",
      yield* env("APPLE_CERTIFICATE_PASSWORD"),
      "-T",
      "/usr/bin/codesign",
      "-T",
      "/usr/bin/productbuild",
      "-T",
      "/usr/bin/productsign",
      "-T",
      "/usr/bin/security",
    ]);
  }
  yield* exec([
    "security",
    "list-keychains",
    "-d",
    "user",
    "-s",
    keychain,
    "login.keychain-db",
  ]);
  yield* exec(["security", "default-keychain", "-s", keychain]);
  yield* exec([
    "security",
    "set-key-partition-list",
    "-S",
    "apple-tool:,apple:,codesign:",
    "-s",
    "-k",
    password,
    keychain,
  ]);
});

/** The bundles a release signs, each with its profile's label and output prefix. */
export const PROFILES = [
  { identifier: APP_BUNDLE_ID, label: "App", prefix: "app" },
  {
    identifier: SHARE_EXTENSION_BUNDLE_ID,
    label: "Share Extension",
    prefix: "share",
  },
  {
    identifier: SAFARI_EXTENSION_BUNDLE_ID,
    label: "Safari Extension",
    prefix: "safari",
  },
  {
    identifier: WIDGETS_EXTENSION_BUNDLE_ID,
    label: "Widgets Extension",
    prefix: "widgets",
  },
] as const;

/** Where each platform keeps the app identifier in entitlements. */
const appIdentifierKey = (platform: Platform) =>
  platform.platform === "IOS"
    ? "application-identifier"
    : "com.apple.application-identifier";

/** The registered bundle ID for `identifier` on the platform (or universal). */
export const bundleIdFor = (
  bundleIds: unknown,
  identifier: string,
  platform: string
) =>
  rowsOf(bundleIds)
    .filter(
      (row) =>
        pick(row, ["attributes", "identifier"]) === identifier &&
        ["UNIVERSAL", platform].includes(
          pick(row, ["attributes", "platform"]) ?? ""
        )
    )
    .map((row) => pick(row, ["id"]))
    .find(Boolean);

/** The profile name for a bundle, tied to the certificate it signs with. */
export const profileName = (
  platform: Platform,
  label: string,
  certificateId: string
) => `Teak Apple ${platform.label} ${label} ${certificateId.slice(-8)}`;

/** One value from a plist, by PlistBuddy key path. */
const plistValue = (path: string, key: string) =>
  exec(["/usr/libexec/PlistBuddy", "-c", `Print :${key}`, path]).pipe(
    Effect.map((text) => text.trim())
  );

/** Decodes a signed provisioning profile to its plist. */
const profilePlist = Effect.fn("apple.profilePlist")(function* (
  profile: string,
  into: string
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .writeFileString(
      into,
      yield* exec(["security", "cms", "-D", "-i", profile])
    )
    .pipe(Effect.orDie);
  return into;
});

/** Whether PlistBuddy's printed array lists `value`. */
export const arrayHas = (printed: string, value: string) =>
  printed.split("\n").some((line) => line.trim() === value);

/** An App Store profile per bundle, reused or created, installed for Xcode. */
export const profiles = Effect.fn("apple.profiles")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* currentPlatform;
  const certificateId = yield* env("CERTIFICATE_ID");
  const bundleIds = yield* asc(["bundle-ids", "list", "--paginate"]);
  const existing = yield* asc([
    "profiles",
    "list",
    "--profile-type",
    platform.profile_type,
    "--profile-state",
    "ACTIVE",
    "--paginate",
  ]);
  const installed = join(
    homedir(),
    "Library/MobileDevice/Provisioning Profiles"
  );
  yield* fs.makeDirectory(installed, { recursive: true }).pipe(Effect.orDie);
  const extension =
    platform.platform === "IOS" ? "mobileprovision" : "provisionprofile";
  for (const { identifier, label, prefix } of PROFILES) {
    const bundleId = bundleIdFor(bundleIds, identifier, platform.platform);
    if (!bundleId) {
      return yield* new ScriptFailure({
        message: `Missing exact ${platform.label} bundle ID: ${identifier}. Register it once. ${SETUP}`,
      });
    }
    const name = profileName(platform, label, certificateId);
    let profileId = rowsOf(existing)
      .filter(
        (row) =>
          pick(row, ["attributes", "name"]) === name &&
          pick(row, ["attributes", "profileState"]) === "ACTIVE"
      )
      .map((row) => pick(row, ["id"]))
      .find(Boolean);
    if (!profileId) {
      profileId = pick(
        yield* asc([
          "profiles",
          "create",
          "--name",
          name,
          "--profile-type",
          platform.profile_type,
          "--bundle",
          bundleId,
          "--certificate",
          certificateId,
        ]),
        ["data", "id"],
        ["id"]
      );
    }
    if (!profileId) {
      return yield* new ScriptFailure({
        message: `asc didn't create the ${name} profile.`,
      });
    }
    const profile = yield* temp(`${prefix}.${extension}`);
    yield* exec([
      "asc",
      "profiles",
      "download",
      "--id",
      profileId,
      "--output",
      profile,
    ]);
    const plist = yield* profilePlist(
      profile,
      yield* temp(`${prefix}-profile.plist`)
    );
    const uuid = yield* plistValue(plist, "UUID");
    const resolvedName = yield* plistValue(plist, "Name");
    const applicationIdentifier = yield* plistValue(
      plist,
      `Entitlements:${appIdentifierKey(platform)}`
    );
    if (applicationIdentifier !== `${TEAM_ID}.${identifier}`) {
      return yield* new ScriptFailure({
        message: `Provisioning profile identity mismatch for ${identifier}.`,
      });
    }
    const groups = yield* plistValue(
      plist,
      "Entitlements:com.apple.security.application-groups"
    ).pipe(Effect.orElseSucceed(() => ""));
    if (!arrayHas(groups, APP_GROUP)) {
      return yield* new ScriptFailure({
        message: `The ${identifier} profile doesn't include ${APP_GROUP}. Assign the App Group to that identifier once. ${SETUP}`,
      });
    }
    yield* fs
      .copyFile(profile, join(installed, `${uuid}.${extension}`))
      .pipe(Effect.orDie);
    yield* output({ [`${prefix}_name`]: resolvedName });
  }
});

/** The profile names the archive and export steps get from `profiles`. */
const profileNames = Effect.all({
  app: env("APP_PROFILE_NAME"),
  share: env("SHARE_PROFILE_NAME"),
  safari: env("SAFARI_PROFILE_NAME"),
  widgets: env("WIDGETS_PROFILE_NAME"),
});

/** Archives the Release build, signed by hand with the release's profiles. */
export const archive = Effect.fn("apple.archive")(function* () {
  const platform = yield* currentPlatform;
  const names = yield* profileNames;
  const path = yield* temp(`Teak-${platform.slug}.xcarchive`);
  // Each target picks its profile by bundle ID, so the project keeps
  // automatic signing for local builds:
  // TEAK_PROFILE_<bundle id as identifier> = profile name.
  yield* execStreaming(
    [
      "xcodebuild",
      "archive",
      "-project",
      PROJECT_PATH,
      "-scheme",
      SCHEME_NAME,
      "-configuration",
      "Release",
      "-destination",
      platform.destination,
      "-archivePath",
      path,
      `DEVELOPMENT_TEAM=${TEAM_ID}`,
      `MARKETING_VERSION=${yield* env("VERSION")}`,
      `CURRENT_PROJECT_VERSION=${yield* env("BUILD_NUMBER")}`,
      `TEAK_POSTHOG_TOKEN=${yield* env("POSTHOG_PROJECT_TOKEN")}`,
      "CODE_SIGN_STYLE=Manual",
      `CODE_SIGN_IDENTITY=${yield* env("SIGNING_IDENTITY")}`,
      "PROVISIONING_PROFILE_SPECIFIER=$(TEAK_PROFILE_$(PRODUCT_BUNDLE_IDENTIFIER:identifier))",
      `TEAK_PROFILE_com_praveenjuge_teak=${names.app}`,
      `TEAK_PROFILE_com_praveenjuge_teak_share_extension=${names.share}`,
      `TEAK_PROFILE_com_praveenjuge_teak_safari_extension=${names.safari}`,
      `TEAK_PROFILE_com_praveenjuge_teak_widgets=${names.widgets}`,
    ],
    { cwd: ROOT }
  );
  yield* output({ path });
});

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/** Xcode's export options for a manual App Store Connect export. */
export const exportOptions = ({
  platform,
  signingIdentity,
  installerIdentity,
  profiles: names,
}: {
  readonly platform: Platform;
  readonly signingIdentity: string;
  readonly installerIdentity?: string;
  readonly profiles: Readonly<Record<string, string>>;
}) => {
  const string = (key: string, value: string) =>
    `\t<key>${escapeXml(key)}</key>\n\t<string>${escapeXml(value)}</string>\n`;
  const installer =
    platform.platform === "MAC_OS" && installerIdentity
      ? string("installerSigningCertificate", installerIdentity)
      : "";
  const profileEntries = Object.entries(names)
    .map(
      ([bundle, name]) =>
        `\t\t<key>${escapeXml(bundle)}</key>\n\t\t<string>${escapeXml(name)}</string>\n`
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${string("method", "app-store-connect")}${string("destination", "export")}${string("teamID", TEAM_ID)}${string("signingStyle", "manual")}${string("signingCertificate", signingIdentity)}${installer}\t<key>manageAppVersionAndBuildNumber</key>
\t<false/>
\t<key>provisioningProfiles</key>
\t<dict>
${profileEntries}\t</dict>
</dict>
</plist>
`;
};

/** Exports the signed App Store package and copies it under its release name. */
export const exportPackage = Effect.fn("apple.export")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* currentPlatform;
  const names = yield* profileNames;
  const exportPath = yield* temp(`apple-${platform.slug}-export`);
  const optionsPath = yield* temp(`Apple-${platform.slug}-ExportOptions.plist`);
  yield* fs
    .writeFileString(
      optionsPath,
      exportOptions({
        platform,
        signingIdentity: yield* env("SIGNING_IDENTITY"),
        installerIdentity: yield* optionalEnv("INSTALLER_IDENTITY"),
        profiles: {
          [APP_BUNDLE_ID]: names.app,
          [SHARE_EXTENSION_BUNDLE_ID]: names.share,
          [SAFARI_EXTENSION_BUNDLE_ID]: names.safari,
          [WIDGETS_EXTENSION_BUNDLE_ID]: names.widgets,
        },
      })
    )
    .pipe(Effect.orDie);
  yield* execStreaming([
    "xcodebuild",
    "-exportArchive",
    "-archivePath",
    yield* env("ARCHIVE_PATH"),
    "-exportPath",
    exportPath,
    "-exportOptionsPlist",
    optionsPath,
  ]);
  const packages = (yield* fs.readDirectory(exportPath).pipe(Effect.orDie))
    .filter((name) => name.endsWith(`.${platform.artifact}`))
    .map((name) => join(exportPath, name));
  const size = packages[0]
    ? yield* fs.stat(packages[0]).pipe(
        Effect.map((info) => Number(info.size)),
        Effect.orElseSucceed(() => 0)
      )
    : 0;
  if (packages.length !== 1 || size === 0) {
    return yield* new ScriptFailure({
      message: `Expected exactly one non-empty exported .${platform.artifact}.`,
    });
  }
  const release = yield* temp(
    `Teak-${yield* env("VERSION")}-${platform.slug}.${platform.artifact}`
  );
  yield* fs.copyFile(packages[0] ?? "", release).pipe(Effect.orDie);
  yield* output({ path: release });
});

/** What a bundle's Info.plist says, as `bundleProblem` checks it. */
export interface BundleInfo {
  readonly appApiUrl: string;
  readonly buildNumber: string;
  readonly bundleId: string;
  readonly environment: string;
  readonly posthogToken: string | undefined;
  readonly version: string;
}

/**
 * What's wrong with a signed bundle's Info.plist, if anything: its identity
 * and versions, the production API, and a PostHog token on the app only.
 */
export const bundleProblem = (
  info: BundleInfo,
  expected: {
    readonly bundleId: string;
    readonly version: string;
    readonly buildNumber: string;
  }
) => {
  if (
    info.bundleId !== expected.bundleId ||
    info.version !== expected.version ||
    info.buildNumber !== expected.buildNumber
  ) {
    return `${expected.bundleId} identity mismatch: ${info.bundleId} ${info.version} (${info.buildNumber}).`;
  }
  if (
    info.appApiUrl !== EXPECTED_APP_API_URL ||
    info.environment !== "production"
  ) {
    return `${expected.bundleId} is missing the production runtime configuration.`;
  }
  if (expected.bundleId === APP_BUNDLE_ID && !info.posthogToken) {
    return `${expected.bundleId} has no TeakPostHogToken; the archive must get POSTHOG_PROJECT_TOKEN.`;
  }
  if (expected.bundleId !== APP_BUNDLE_ID && info.posthogToken !== undefined) {
    return `${expected.bundleId} must not carry TeakPostHogToken; only the app reports to PostHog.`;
  }
};

const plistRaw = (path: string, key: string) =>
  exec(["plutil", "-extract", key, "raw", path]).pipe(
    Effect.map((text) => text.trim())
  );

/** Directories `find` lists under `root` matching `args`. */
const findDirectories = (root: string, args: readonly string[]) =>
  exec(["find", root, ...args, "-type", "d"]).pipe(
    Effect.map((text) => text.split("\n").filter(Boolean))
  );

/**
 * Checks the signed package: one app with the share, Safari and widgets
 * extensions, each with the release's identity, versions, production
 * configuration, entitlements and embedded profile, and valid signatures.
 */
export const verifyPackage = Effect.fn("apple.verifyPackage")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* currentPlatform;
  const version = yield* env("VERSION");
  const buildNumber = yield* env("BUILD_NUMBER");
  const packagePath = yield* env("PACKAGE_PATH");
  const expanded = yield* temp(`apple-${platform.slug}-expanded`);
  const ios = platform.platform === "IOS";
  const contents = ios ? "" : "Contents/";
  const embedded = ios
    ? "embedded.mobileprovision"
    : "Contents/embedded.provisionprofile";
  const identifierKey = appIdentifierKey(platform);
  if (ios) {
    yield* exec(["unzip", "-q", packagePath, "-d", expanded]);
  } else {
    yield* exec(["pkgutil", "--check-signature", packagePath], { echo: true });
    yield* exec(["pkgutil", "--expand-full", packagePath, expanded]);
  }
  const apps = ios
    ? yield* findDirectories(join(expanded, "Payload"), [
        "-mindepth",
        "1",
        "-maxdepth",
        "1",
        "-name",
        "*.app",
      ])
    : yield* findDirectories(expanded, ["-name", "*.app", "-prune"]);
  const [app] = apps;
  if (apps.length !== 1 || !app) {
    return yield* new ScriptFailure({
      message: `Expected exactly one app in the signed ${platform.label} package.`,
    });
  }
  const extensions = yield* findDirectories(join(app, `${contents}PlugIns`), [
    "-mindepth",
    "1",
    "-maxdepth",
    "1",
    "-name",
    "*.appex",
  ]);
  if (extensions.length !== EXTENSION_BUNDLE_IDS.length) {
    return yield* new ScriptFailure({
      message: `Expected the share, Safari and widgets extensions in the signed ${platform.label} app.`,
    });
  }

  const fail = (message: string) => new ScriptFailure({ message });
  const verifyBundle = Effect.fn("apple.verifyBundle")(function* (
    bundle: string,
    expected: string
  ) {
    const plist = join(bundle, `${contents}Info.plist`);
    const problem = bundleProblem(
      {
        bundleId: yield* plistRaw(plist, "CFBundleIdentifier"),
        version: yield* plistRaw(plist, "CFBundleShortVersionString"),
        buildNumber: yield* plistRaw(plist, "CFBundleVersion"),
        appApiUrl: yield* plistRaw(plist, "TeakAppAPIURL"),
        environment: yield* plistRaw(plist, "TeakEnvironment"),
        posthogToken: yield* plistRaw(plist, "TeakPostHogToken").pipe(
          Effect.orElseSucceed(() => undefined)
        ),
      },
      { bundleId: expected, version, buildNumber }
    );
    if (problem) {
      return yield* fail(problem);
    }
    const entitlements = yield* temp(
      `apple-${platform.slug}-${expected}-entitlements.plist`
    );
    yield* fs
      .writeFileString(
        entitlements,
        yield* exec(["codesign", "-d", "--entitlements", ":-", bundle])
      )
      .pipe(Effect.orDie);
    if (
      (yield* plistValue(entitlements, identifierKey)) !==
      `${TEAM_ID}.${expected}`
    ) {
      return yield* fail(
        `${expected} application identifier entitlement mismatch.`
      );
    }
    if (
      (yield* plistValue(entitlements, "keychain-access-groups:0")) !==
      `${TEAM_ID}.${APP_BUNDLE_ID}`
    ) {
      return yield* fail(`${expected} keychain access group mismatch.`);
    }
    if (
      (yield* plistValue(
        entitlements,
        "com.apple.security.application-groups:0"
      )) !== APP_GROUP
    ) {
      return yield* fail(`${expected} App Group mismatch.`);
    }
    if (
      !ios &&
      (yield* plistValue(entitlements, "com.apple.security.app-sandbox")) !==
        "true"
    ) {
      return yield* fail(`${expected} is not sandboxed.`);
    }
    const profile = yield* profilePlist(
      join(bundle, embedded),
      yield* temp(`apple-${platform.slug}-${expected}-embedded.plist`)
    );
    if (
      (yield* plistValue(profile, `Entitlements:${identifierKey}`)) !==
      `${TEAM_ID}.${expected}`
    ) {
      return yield* fail(
        `Embedded provisioning profile mismatch for ${expected}.`
      );
    }
  });

  yield* verifyBundle(app, APP_BUNDLE_ID);
  const seen = new Set<string>();
  for (const extension of extensions) {
    const id = yield* plistRaw(
      join(extension, `${contents}Info.plist`),
      "CFBundleIdentifier"
    );
    if (!(EXTENSION_BUNDLE_IDS as readonly string[]).includes(id)) {
      return yield* fail(`Unexpected extension in the signed app: ${id}.`);
    }
    yield* verifyBundle(extension, id);
    yield* exec(["codesign", "--verify", "--strict", extension]);
    seen.add(id);
  }
  if (seen.size !== EXTENSION_BUNDLE_IDS.length) {
    return yield* fail(
      "The signed app must contain the share, Safari and widgets extensions."
    );
  }
  yield* exec(["codesign", "--verify", "--deep", "--strict", app]);
  yield* summary(
    `- Signed ${platform.label} package: verified ${version}/${buildNumber} for the app, share extension, Safari extension, and widgets extension`
  );
});

/** Uploads the archive's dSYMs to PostHog, when its CLI key is set. */
export const dsyms = Effect.fn("apple.dsyms")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* currentPlatform;
  if (
    (yield* optionalEnv("POSTHOG_CLI_API_KEY")) === undefined ||
    (yield* optionalEnv("POSTHOG_CLI_PROJECT_ID")) === undefined
  ) {
    yield* Console.log(
      "::warning::Skipping the dSYM upload: POSTHOG_CLI_API_KEY or POSTHOG_CLI_PROJECT_ID isn't set."
    );
    yield* summary(
      "- PostHog dSYMs: skipped, POSTHOG_CLI_API_KEY or POSTHOG_CLI_PROJECT_ID isn't set"
    );
    return;
  }
  const directory = join(yield* env("ARCHIVE_PATH"), "dSYMs");
  const found = yield* fs
    .readDirectory(directory)
    .pipe(Effect.orElseSucceed(() => [] as string[]));
  if (!found.some((name) => name.endsWith(".dSYM"))) {
    return yield* new ScriptFailure({
      message: `The ${platform.label} archive has no dSYMs.`,
    });
  }
  const version = yield* env("VERSION");
  const buildNumber = yield* env("BUILD_NUMBER");
  yield* execStreaming(
    [
      "npx",
      "--yes",
      `@posthog/cli@${POSTHOG_CLI_VERSION}`,
      "dsym",
      "upload",
      "--directory",
      directory,
      "--main-dsym",
      "Teak.app.dSYM",
      "--release-name",
      APP_BUNDLE_ID,
      "--release-version",
      version,
      "--build",
      buildNumber,
      "--include-source",
    ],
    { env: { POSTHOG_CLI_HOST } }
  );
  yield* summary(
    `- PostHog dSYMs: uploaded for ${APP_BUNDLE_ID} ${version} (${buildNumber})`
  );
});

/** The handoff descriptor the submit job checks the package against. */
export interface Handoff {
  readonly buildNumber: string;
  readonly fileName: string;
  readonly platform: string;
  readonly sha256: string;
  readonly version: string;
}

/** Puts the verified package and its descriptor in one folder to upload. */
export const handoff = Effect.fn("apple.handoff")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const packagePath = yield* env("PACKAGE_PATH");
  const directory = yield* temp("apple-handoff");
  yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.orDie);
  yield* fs
    .copyFile(packagePath, join(directory, basename(packagePath)))
    .pipe(Effect.orDie);
  const descriptor: Handoff = {
    version: yield* env("VERSION"),
    platform: yield* env("PLATFORM"),
    buildNumber: yield* env("BUILD_NUMBER"),
    sha256: yield* sha256File(packagePath),
    fileName: basename(packagePath),
  };
  yield* fs
    .writeFileString(
      join(directory, "apple-handoff.json"),
      `${JSON.stringify(descriptor)}\n`
    )
    .pipe(Effect.orDie);
  yield* output({ directory });
});
