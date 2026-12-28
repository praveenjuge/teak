import { afterAll, expect, spyOn } from "bun:test";
import * as fs from "node:fs";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, FileSystem, Layer, Option } from "effect";
import {
  type CredentialLockPath,
  credentialLock,
  credentialLockPath,
} from "./credentialLock";

const withLock = <A, E>(
  path: CredentialLockPath,
  work: Effect.Effect<A, E>,
  waitMs?: number,
  files: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer
) => credentialLock(path, work, waitMs).pipe(Effect.provide(files));

/** The attempt must fail with `message`, or with any failure. */
const refused = <A, E extends { readonly message: string }>(
  attempt: Effect.Effect<A, E>,
  message = ""
) =>
  attempt.pipe(
    Effect.flip,
    Effect.map((error) => expect(error.message).toContain(message))
  );

/** Node's file system with some operations replaced, to force a race. */
const fileSystemWith = (
  change: (files: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>
) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (files) => ({
      ...files,
      ...change(files),
    }))
  ).pipe(Layer.provide(NodeFileSystem.layer));

const until = Effect.fnUntraced(function* (ready: () => boolean, ms: number) {
  const deadline = performance.now() + ms;
  while (!ready() && performance.now() < deadline) {
    yield* Effect.sleep("5 millis");
  }
});

const base = mkdtempSync(join(tmpdir(), "teak-lock-test-"));
const modulePath = new URL("./credentialLock.ts", import.meta.url).pathname;
const moduleDirectory = new URL(".", import.meta.url).pathname;
afterAll(() => rmSync(base, { recursive: true, force: true }));
let count = 0;
function fixture() {
  return credentialLockPath(base, `${count++}`);
}
function child(path: string, body: string, journal = "") {
  return Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "-e",
      `
    const {credentialLock} = await import(process.argv[1]);
    import {appendFileSync} from "node:fs";
    import {Effect} from "effect";
    import {layer} from "@effect/platform-node/NodeFileSystem";
    const path = process.argv[2]; const journal = process.argv[3];
    await Effect.runPromise(
      credentialLock(path, Effect.promise(async () => { ${body} })).pipe(Effect.provide(layer)));
  `,
      modulePath,
      path,
      journal,
    ],
    { stdout: "pipe", stderr: "pipe" }
  );
}
const successful = Effect.fnUntraced(function* (
  process: ReturnType<typeof child>
) {
  const [status, stderr] = yield* Effect.all(
    [
      Effect.promise(() => process.exited),
      Effect.promise(() => new Response(process.stderr).text()),
    ],
    { concurrency: "unbounded" }
  );
  expect(stderr).toBe("");
  expect(status).toBe(0);
});

it.live(
  "separate processes serialize critical sections with private metadata",
  () =>
    Effect.gen(function* () {
      const path = fixture();
      const journal = join(base, "journal");
      const work = `appendFileSync(journal, "start\\n");
    await Bun.sleep(80); appendFileSync(journal, "end\\n");`;
      yield* Effect.all(
        [
          successful(child(path, work, journal)),
          successful(child(path, work, journal)),
          successful(child(path, work, journal)),
        ],
        { concurrency: "unbounded" }
      );
      expect(readFileSync(journal, "utf8")).toBe(
        "start\nend\nstart\nend\nstart\nend\n"
      );
      yield* withLock(
        path,
        Effect.sync(() => {
          if (process.platform !== "win32") {
            expect(statSync(path).mode % 0o1000).toBe(0o700);
            expect(statSync(join(path, "owner.json")).mode % 0o1000).toBe(
              0o600
            );
          }
          expect(
            Object.keys(
              JSON.parse(readFileSync(join(path, "owner.json"), "utf8"))
            ).sort()
          ).toEqual(["nonce", "pid"]);
        })
      );
    })
);

it.live("interrupting during owner publication releases the lock", () =>
  Effect.gen(function* () {
    const path = fixture();
    const controller = new AbortController();
    const layer = fileSystemWith((files) => ({
      rename: (from, to) =>
        files
          .rename(from, to)
          .pipe(Effect.tap(() => Effect.sync(() => controller.abort()))),
    }));
    const result = yield* Effect.promise(() =>
      Effect.runPromiseExit(
        credentialLock(path, Effect.never).pipe(Effect.provide(layer)),
        { signal: controller.signal }
      )
    );
    expect(result._tag).toBe("Failure");
    expect(fs.existsSync(path)).toBe(false);
  })
);

it.live("failed work releases the lock without hiding its error", () =>
  Effect.gen(function* () {
    const path = fixture();
    yield* refused(
      withLock(path, Effect.fail(new Error("work failed"))),
      "work failed"
    );
    expect(yield* withLock(path, Effect.succeed("reacquired"))).toBe(
      "reacquired"
    );
  })
);

it.live(
  "recovers the lock only after its separate owner process has exited",
  () =>
    Effect.gen(function* () {
      const path = fixture();
      const crashed = child(path, "process.exit(19)");
      expect(yield* Effect.promise(() => crashed.exited)).toBe(19);
      expect(yield* withLock(path, Effect.succeed("recovered"), 1000)).toBe(
        "recovered"
      );
    })
);

it.live("a live owner is never displaced and a contender times out", () =>
  Effect.gen(function* () {
    const path = fixture();
    const owner = child(path, 'console.log("ready"); await Bun.sleep(400);');
    const reader = owner.stdout.getReader();
    yield* Effect.promise(() => reader.read());
    reader.releaseLock();
    const before = readFileSync(join(path, "owner.json"), "utf8");
    yield* refused(
      withLock(path, Effect.succeed("must not execute"), 40),
      "Timed out"
    );
    expect(readFileSync(join(path, "owner.json"), "utf8")).toBe(before);
    yield* successful(owner);
  })
);

it.live(
  "missing and malformed owners fail closed without age-based recovery",
  () =>
    Effect.gen(function* () {
      const path = fixture();
      mkdirSync(path, { mode: 0o700 });
      yield* refused(
        withLock(path, Effect.succeed("must not execute"), 30),
        "Timed out"
      );
      writeFileSync(
        join(path, "owner.json"),
        JSON.stringify({ pid: -1, nonce: "unknown" }),
        { mode: 0o600 }
      );
      yield* refused(
        withLock(path, Effect.succeed("must not execute"), 30),
        "uncertain"
      );
    })
);

it.live("rejects symlink and public lock directories", () =>
  Effect.gen(function* () {
    const target = fixture();
    mkdirSync(target, { mode: 0o700 });
    const link = fixture();
    symlinkSync(target, link, "dir");
    yield* refused(
      withLock(link, Effect.succeed("must not execute"), 30),
      "Unsafe"
    );
    if (process.platform !== "win32") {
      const publicPath = fixture();
      mkdirSync(publicPath, { mode: 0o755 });
      fs.chmodSync(publicPath, 0o755);
      yield* refused(
        withLock(publicPath, Effect.succeed("must not execute"), 30),
        "Unsafe"
      );
    }
  })
);

it.live("release refuses to remove another owner's metadata", () =>
  Effect.gen(function* () {
    const path = fixture();
    yield* refused(
      withLock(
        path,
        Effect.sync(() => {
          const owner = JSON.parse(
            readFileSync(join(path, "owner.json"), "utf8")
          );
          writeFileSync(
            join(path, "owner.json"),
            JSON.stringify({
              ...owner,
              nonce: "00000000-0000-0000-0000-000000000000",
            })
          );
        })
      ),
      "uncertain"
    );
    expect(
      JSON.parse(readFileSync(join(path, "owner.json"), "utf8")).nonce
    ).toBe("00000000-0000-0000-0000-000000000000");
  })
);

it.live("concurrent processes recover one dead owner without overlapping", () =>
  Effect.gen(function* () {
    const path = fixture();
    const crashed = child(path, "process.exit(19)");
    expect(yield* Effect.promise(() => crashed.exited)).toBe(19);
    const journal = join(base, "recovery-journal");
    const work = `appendFileSync(journal, "start\\n");
    await Bun.sleep(30); appendFileSync(journal, "end\\n");`;
    yield* Effect.all(
      [
        successful(child(path, work, journal)),
        successful(child(path, work, journal)),
        successful(child(path, work, journal)),
      ],
      { concurrency: "unbounded" }
    );
    expect(readFileSync(journal, "utf8")).toBe(
      "start\nend\nstart\nend\nstart\nend\n"
    );
  })
);

it.live("a dead owner's uncertain reclamation marker is not stolen", () =>
  Effect.gen(function* () {
    const path = fixture();
    expect(
      yield* Effect.promise(() => child(path, "process.exit(19)").exited)
    ).toBe(19);
    writeFileSync(join(path, "reclaim.json"), "uncertain", { mode: 0o600 });
    yield* refused(withLock(path, Effect.succeed("must not execute"), 40));
    expect(readFileSync(join(path, "reclaim.json"), "utf8")).toBe("uncertain");
  })
);

it.live("rejects owner metadata symlinks", () =>
  Effect.gen(function* () {
    const path = fixture();
    mkdirSync(path, { mode: 0o700 });
    const target = join(base, "foreign-metadata");
    writeFileSync(target, "must not be read", { mode: 0o600 });
    symlinkSync(target, join(path, "owner.json"));
    yield* refused(
      withLock(path, Effect.succeed("must not execute"), 30),
      "Unsafe"
    );
    expect(readFileSync(target, "utf8")).toBe("must not be read");
  })
);

it.live("rejects hard-linked owner metadata", () =>
  Effect.gen(function* () {
    const path = fixture();
    mkdirSync(path, { mode: 0o700 });
    const owner = JSON.stringify({
      pid: process.pid,
      nonce: "00000000-0000-0000-0000-000000000000",
    });
    writeFileSync(join(path, "owner.json"), owner, { mode: 0o600 });
    fs.linkSync(join(path, "owner.json"), join(base, "foreign-hard-link"));
    yield* refused(
      withLock(path, Effect.succeed("must not execute"), 30),
      "Unsafe"
    );
    expect(readFileSync(join(path, "owner.json"), "utf8")).toBe(owner);
  })
);

it.live(
  "a contender inspecting metadata as its owner releases waits instead of failing",
  () =>
    Effect.gen(function* () {
      const path = fixture();
      mkdirSync(path, { mode: 0o700 });
      writeFileSync(
        join(path, "owner.json"),
        JSON.stringify({
          pid: process.pid,
          nonce: "00000000-0000-0000-0000-000000000000",
        }),
        { mode: 0o600 }
      );
      // Linux lstat can resolve owner.json just before the owner's release unlinks
      // it, then report the inode with no links. Reproduce that kernel interleaving.
      let released = false;
      const racing = fileSystemWith((files) => ({
        lstat: (file) =>
          Effect.map(files.lstat(file), (stat) => {
            if (file === join(path, "owner.json") && !released) {
              released = true;
              fs.unlinkSync(join(path, "owner.json"));
              fs.rmdirSync(path);
              return { ...stat, nlink: Option.some(0n) };
            }
            return stat;
          }),
      }));
      expect(
        yield* withLock(path, Effect.succeed("after release"), 1000, racing)
      ).toBe("after release");
      expect(released).toBe(true);
    })
);

it.live(
  "waits through owner metadata publication without inferring death",
  () =>
    Effect.gen(function* () {
      const path = fixture();
      const publisher = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          "-e",
          `
    import {mkdirSync,writeFileSync,unlinkSync,rmdirSync} from "node:fs";
    import {randomUUID} from "node:crypto";
    const path=process.argv[1];
    mkdirSync(path,{mode:0o700}); console.log("created");
    await Bun.sleep(60);
    writeFileSync(path+"/owner.json",JSON.stringify({pid:process.pid,nonce:randomUUID()}),{mode:0o600});
    await Bun.sleep(60);
    unlinkSync(path+"/owner.json"); rmdirSync(path);
  `,
          path,
        ],
        { stdout: "pipe", stderr: "pipe" }
      );
      const reader = publisher.stdout.getReader();
      yield* Effect.promise(() => reader.read());
      reader.releaseLock();
      expect(
        yield* withLock(path, Effect.succeed("after publication"), 1000)
      ).toBe("after publication");
      yield* successful(publisher);
    })
);

it.live("permission-denied PID probes preserve the owner and wait", () =>
  Effect.gen(function* () {
    const path = fixture();
    mkdirSync(path, { mode: 0o700 });
    const owner = JSON.stringify({
      pid: process.pid,
      nonce: "00000000-0000-0000-0000-000000000000",
    });
    writeFileSync(join(path, "owner.json"), owner, { mode: 0o600 });
    // Process liveness is an OS boundary. EPERM proves existence, not death.
    const probe = spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("permission denied"), { code: "EPERM" });
    });
    yield* Effect.gen(function* () {
      yield* refused(
        withLock(path, Effect.succeed("must not execute"), 30),
        "Timed out"
      );
      expect(readFileSync(join(path, "owner.json"), "utf8")).toBe(owner);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          probe.mockRestore();
        })
      )
    );
  })
);

it.live(
  "a stale dead-owner snapshot cannot insert metadata into a replacement lock",
  () =>
    Effect.gen(function* () {
      const path = fixture();
      expect(
        yield* Effect.promise(() => child(path, "process.exit(19)").exited)
      ).toBe(19);
      const previous = JSON.parse(
        readFileSync(join(path, "owner.json"), "utf8")
      );
      const replacement = JSON.stringify({
        pid: process.pid,
        nonce: crypto.randomUUID(),
      });
      const retired = fixture();
      const originalKill = process.kill.bind(process);
      let replaced = false;
      const probe = spyOn(process, "kill").mockImplementation((pid, signal) => {
        if (pid === previous.pid && !replaced) {
          replaced = true;
          fs.renameSync(path, retired);
          mkdirSync(path, { mode: 0o700 });
          writeFileSync(join(path, "owner.json"), replacement, { mode: 0o600 });
          throw Object.assign(new Error("dead"), { code: "ESRCH" });
        }
        return originalKill(pid, signal);
      });
      yield* Effect.gen(function* () {
        yield* refused(
          withLock(path, Effect.succeed("must not execute"), 50),
          "Timed out"
        );
        expect(readFileSync(join(path, "owner.json"), "utf8")).toBe(
          replacement
        );
        expect(fs.readdirSync(path)).toEqual(["owner.json"]);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            probe.mockRestore();
          })
        )
      );
    })
);

it.live(
  "a stale contender cannot republish metadata between dead-owner removal and rmdir",
  () =>
    Effect.gen(function* () {
      const path = fixture();
      expect(
        yield* Effect.promise(() => child(path, "process.exit(19)").exited)
      ).toBe(19);
      const previous = JSON.parse(
        readFileSync(join(path, "owner.json"), "utf8")
      );
      const gate = fixture();
      const attempted = fixture();
      const contender = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          "-e",
          `
    import * as fs from "node:fs";
    const [modulePath,path,pid,gate,attempted] = process.argv.slice(1);
    const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);
    const originalKill = process.kill.bind(process);
    let first = true;
    process.kill = (value,signal) => {
      if (value === Number(pid) && first) {
        first = false; console.log("snapshot");
        while (!fs.existsSync(gate)) pause();
      }
      return originalKill(value,signal);
    };
    const {Effect, FileSystem, Layer} = await import("effect");
    const NodeFileSystem = await import("@effect/platform-node/NodeFileSystem");
    const noting = Layer.effect(FileSystem.FileSystem, Effect.map(FileSystem.FileSystem, (files) => ({
      ...files,
      writeFileString: (file, data, options) => file.includes("reclaim")
        ? files.writeFileString(file, data, options).pipe(
            Effect.ensuring(Effect.sync(() => fs.writeFileSync(attempted, "attempted"))))
        : files.writeFileString(file, data, options),
    }))).pipe(Layer.provide(NodeFileSystem.layer));
    const {credentialLock} = await import(modulePath);
    await Effect.runPromise(credentialLock(path, Effect.void, 2000).pipe(Effect.provide(noting)));
  `,
          modulePath,
          path,
          String(previous.pid),
          gate,
          attempted,
        ],
        { cwd: moduleDirectory, stdout: "pipe", stderr: "pipe" }
      );
      const reader = contender.stdout.getReader();
      const ready = yield* Effect.promise(() => reader.read());
      reader.releaseLock();
      expect(new TextDecoder().decode(ready.value)).toContain("snapshot");
      let interleaved = false;
      const pausing = fileSystemWith((files) => ({
        remove: (file, options) =>
          file === path && !interleaved
            ? Effect.gen(function* () {
                interleaved = true;
                writeFileSync(gate, "resume");
                yield* until(() => fs.existsSync(attempted), 1000);
                expect(fs.existsSync(attempted)).toBe(true);
              }).pipe(Effect.andThen(files.remove(file, options)))
            : files.remove(file, options),
      }));
      yield* Effect.gen(function* () {
        expect(
          yield* withLock(path, Effect.succeed("winner"), 2000, pausing)
        ).toBe("winner");
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            writeFileSync(gate, "resume");
          })
        )
      );
      yield* successful(contender);
      expect(interleaved).toBe(true);
    })
);

it.live(
  "claim cleanup refuses a replaced inode even when its owner metadata matches",
  () =>
    Effect.gen(function* () {
      const path = fixture();
      expect(
        yield* Effect.promise(() => child(path, "process.exit(19)").exited)
      ).toBe(19);
      const previous = JSON.parse(
        readFileSync(join(path, "owner.json"), "utf8")
      );
      const marker = `${path}.reclaim-${previous.nonce}`;
      const retired = fixture();
      const originalKill = process.kill.bind(process);
      let probes = 0;
      const probe = spyOn(process, "kill").mockImplementation((pid, signal) => {
        if (pid === previous.pid && ++probes === 2) {
          const metadata = readFileSync(marker, "utf8");
          fs.renameSync(marker, retired);
          writeFileSync(marker, metadata, { mode: 0o600 });
        }
        return originalKill(pid, signal);
      });
      yield* Effect.gen(function* () {
        yield* refused(
          withLock(path, Effect.succeed("must not execute"), 1000),
          "uncertain"
        );
        expect(readFileSync(marker, "utf8")).toBe(
          readFileSync(retired, "utf8")
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            probe.mockRestore();
          })
        )
      );
    })
);

it.live(
  "contenders never parse partial owner metadata during publication",
  () =>
    Effect.gen(function* () {
      const path = fixture();
      const result = fixture();
      let contender: ReturnType<typeof Bun.spawn> | undefined;
      const publishing = fileSystemWith((files) => ({
        writeFileString: (file, data, options) =>
          file.startsWith(join(path, "owner"))
            ? Effect.gen(function* () {
                writeFileSync(file, '{"pid":', { mode: 0o600 });
                contender = Bun.spawn(
                  [
                    process.execPath,
                    "--no-env-file",
                    "-e",
                    `
        import {renameSync, writeFileSync} from "node:fs";
        const [modulePath,path,result] = process.argv.slice(1);
        import {Effect} from "effect";
        import {layer} from "@effect/platform-node/NodeFileSystem";
        const {credentialLock} = await import(modulePath);
        const message = await Effect.runPromise(credentialLock(path, Effect.void, 40).pipe(
          Effect.provide(layer), Effect.match({
            onFailure: (error) => error.message, onSuccess: () => "unexpected acquisition" })));
        writeFileSync(result + ".tmp", message);
        renameSync(result + ".tmp", result);
      `,
                    modulePath,
                    path,
                    result,
                  ],
                  { cwd: moduleDirectory, stdout: "pipe", stderr: "pipe" }
                );
                yield* until(() => fs.existsSync(result), 1500);
                expect(fs.existsSync(result)).toBe(true);
                expect(readFileSync(result, "utf8")).toContain("Timed out");
              }).pipe(
                Effect.andThen(
                  files.writeFileString(file, data, { ...options, flag: "w" })
                )
              )
            : files.writeFileString(file, data, options),
      }));
      expect(
        yield* withLock(path, Effect.succeed("published"), 1000, publishing)
      ).toBe("published");
      expect(contender).toBeDefined();
      if (contender) {
        yield* successful(contender);
      }
      expect(yield* withLock(path, Effect.succeed("reacquired"), 1000)).toBe(
        "reacquired"
      );
    })
);
