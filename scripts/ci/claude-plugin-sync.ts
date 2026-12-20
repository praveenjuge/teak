/**
 * Mirrors plugins/teak to praveenjuge/teak-plugin (Claude Plugin Sync):
 * `git subtree split` of the folder, pushed with the mirror's deploy key.
 * Never edit the mirror by hand (.agents/runbooks/releases.md, "Claude directory").
 */
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, FileSystem } from "effect";
import { runScript } from "../lib/runtime.ts";
import { env, exec } from "./actions.ts";

const ROOT = join(import.meta.dir, "../..");
export const MIRROR = "git@github.com:praveenjuge/teak-plugin.git";
/** GitHub's published SSH host key (api.github.com/meta). */
export const GITHUB_HOST_KEY =
  "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

export const syncPlugin = Effect.fn("claudePluginSync")(function* (
  root: string,
  push = true
) {
  const fs = yield* FileSystem.FileSystem;
  const deployKey = yield* env("DEPLOY_KEY");
  const dir = yield* fs.makeTempDirectoryScoped({ directory: tmpdir() });
  const key = join(dir, "teak_plugin");
  const knownHosts = join(dir, "known_hosts");
  yield* fs.writeFileString(key, `${deployKey.trim()}\n`, { mode: 0o600 });
  yield* fs.writeFileString(knownHosts, `${GITHUB_HOST_KEY}\n`);
  yield* exec(
    [
      "git",
      "subtree",
      "split",
      "--prefix",
      "plugins/teak",
      "-b",
      "teak-plugin",
    ],
    {
      cwd: root,
    }
  );
  if (!push) {
    return;
  }
  yield* exec(["git", "push", MIRROR, "teak-plugin:main"], {
    cwd: root,
    env: {
      GIT_SSH_COMMAND: `ssh -i ${key} -o IdentitiesOnly=yes -o UserKnownHostsFile=${knownHosts} -o StrictHostKeyChecking=yes`,
      HOME: homedir(),
    },
  });
}, Effect.scoped);

if (import.meta.main) {
  runScript(syncPlugin(ROOT));
}
