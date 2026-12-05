import {
  type ConvexDocument,
  type Digest,
  documentHash,
  documentId,
  encodeDocument,
  type Row,
  tableDigest,
} from "./codec";
import type { DigestResult, FailedRow, WriteResult } from "./store";
import { COPY_SPECS, type CopySpec, codecFor } from "./tables";

// Copies one user's rows from Convex into teak-api: their vault and their
// rows in D1. It only reads Convex. Running it again is safe: a row already
// stored as it is in Convex isn't written, a row Convex no longer has is
// deleted, and the report then shows nothing written.
//
// Each table is checked by count and digest (src/copy/codec.ts): the source
// side from the documents read, the target side from the stored rows read
// back as documents, so a value the schema can't hold shows as a difference.

/** Reads a user's rows from Convex (`accountCopy:readPage`). */
export interface CopySource {
  readPage: (
    table: string,
    userId: string,
    cursor: string | null,
    numItems: number
  ) => Promise<{ cursor: string | null; docs: ConvexDocument[] }>;
}

/** Convex refused the read itself (unsigned, not allowed): no retry helps. */
export class CopyRefusedError extends Error {
  override readonly name = "CopyRefusedError";
}

/** Where one home's rows go: the user's vault, or D1. */
export interface CopyTarget {
  digest: (spec: CopySpec) => Promise<DigestResult>;
  ids: (spec: CopySpec) => Promise<string[]>;
  remove: (spec: CopySpec, ids: string[]) => Promise<number>;
  write: (spec: CopySpec, rows: Row[]) => Promise<WriteResult>;
}

export interface CopyTargets {
  /** Null when the vault's FTS5 indexes match their tables. */
  checkSearchIndexes: () => Promise<string | null>;
  global: CopyTarget;
  vault: CopyTarget;
}

export interface TableReport {
  /** Rows the source has that couldn't be stored, and stored rows that don't read back. */
  failed: FailedRow[];
  home: CopySpec["home"];
  ok: boolean;
  /** Stored rows deleted because Convex no longer has them. */
  removed: number;
  source: Digest;
  table: string;
  target: Digest;
  /** Rows inserted or changed. */
  written: number;
}

export interface CopyReport {
  finishedAt: number;
  ok: boolean;
  /** Null when the FTS5 indexes match their tables. */
  searchIndexes: string | null;
  startedAt: number;
  tables: TableReport[];
  userId: string;
}

interface Copied {
  failed: FailedRow[];
  /** Each source document's hash, by ID. */
  hashes: Map<string, string>;
  written: number;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Reads a table page by page. A page Convex can't answer (too many bytes
 * read, too large a reply) is asked again at half the size, down to one row.
 */
async function* readTable(
  source: CopySource,
  spec: CopySpec,
  userId: string
): AsyncGenerator<ConvexDocument[]> {
  let cursor: string | null = null;
  let size = spec.pageSize;
  let done = false;
  while (!done) {
    let page: Awaited<ReturnType<CopySource["readPage"]>>;
    try {
      page = await source.readPage(spec.convex, userId, cursor, size);
    } catch (error) {
      if (size === 1 || error instanceof CopyRefusedError) {
        throw new Error(`${spec.convex}: ${message(error)}`);
      }
      size = Math.max(1, Math.floor(size / 2));
      continue;
    }
    yield page.docs;
    cursor = page.cursor;
    done = cursor === null;
  }
}

const copyTable = async (
  source: CopySource,
  target: CopyTarget,
  spec: CopySpec,
  userId: string
): Promise<Copied> => {
  const codec = codecFor(spec);
  const copied: Copied = { failed: [], hashes: new Map(), written: 0 };
  for await (const docs of readTable(source, spec, userId)) {
    const rows: Row[] = [];
    for (const doc of docs) {
      const id = documentId(codec, doc) ?? "(no id)";
      copied.hashes.set(id, documentHash(doc));
      const encoded = encodeDocument(codec, doc);
      if ("error" in encoded) {
        copied.failed.push({ id, error: encoded.error });
      } else {
        rows.push(encoded.row);
      }
    }
    if (rows.length) {
      const result = await target.write(spec, rows);
      copied.written += result.written;
      copied.failed.push(...result.failed);
    }
  }
  return copied;
};

// Deletes in pages, so one call stays small.
const REMOVE_PAGE = 500;

const pruneTable = async (
  target: CopyTarget,
  spec: CopySpec,
  sourceIds: Map<string, string>
) => {
  const stale = (await target.ids(spec)).filter((id) => !sourceIds.has(id));
  let removed = 0;
  for (let start = 0; start < stale.length; start += REMOVE_PAGE) {
    removed += await target.remove(
      spec,
      stale.slice(start, start + REMOVE_PAGE)
    );
  }
  return removed;
};

/**
 * Copies every table in `specs` for `userId`, then checks each. Tables are
 * written in order and pruned in reverse, so a D1 scope that follows a parent
 * row (a subscription's customer) still finds it while its children go.
 */
export const copyAccount = async ({
  now = Date.now,
  source,
  specs = COPY_SPECS,
  targets,
  userId,
}: {
  now?: () => number;
  source: CopySource;
  specs?: readonly CopySpec[];
  targets: CopyTargets;
  userId: string;
}): Promise<CopyReport> => {
  const startedAt = now();
  const targetFor = (spec: CopySpec) => targets[spec.home];

  const copied = new Map<string, Copied>();
  for (const spec of specs) {
    copied.set(
      spec.convex,
      await copyTable(source, targetFor(spec), spec, userId)
    );
  }
  const removed = new Map<string, number>();
  for (const spec of [...specs].reverse()) {
    const { hashes } = copied.get(spec.convex) as Copied;
    removed.set(spec.convex, await pruneTable(targetFor(spec), spec, hashes));
  }

  const tables: TableReport[] = [];
  for (const spec of specs) {
    const { failed, hashes, written } = copied.get(spec.convex) as Copied;
    const sourceDigest = tableDigest([...hashes]);
    const { failed: unreadable, ...target } =
      await targetFor(spec).digest(spec);
    const allFailed = [...failed, ...unreadable];
    tables.push({
      table: spec.convex,
      home: spec.home,
      source: sourceDigest,
      target,
      written,
      removed: removed.get(spec.convex) ?? 0,
      failed: allFailed,
      ok:
        !allFailed.length &&
        sourceDigest.count === target.count &&
        sourceDigest.hash === target.hash,
    });
  }
  const searchIndexes = specs.some((spec) => spec.home === "vault")
    ? await targets.checkSearchIndexes()
    : null;
  return {
    userId,
    ok: tables.every((table) => table.ok) && searchIndexes === null,
    searchIndexes,
    tables,
    startedAt,
    finishedAt: now(),
  };
};

/**
 * Each table's digest as the source has it now, written nowhere: what a
 * move's audit compares with its last copy (src/router/move.ts).
 */
export const sourceDigests = async ({
  source,
  specs = COPY_SPECS,
  userId,
}: {
  source: CopySource;
  specs?: readonly CopySpec[];
  userId: string;
}): Promise<Map<string, Digest>> => {
  const digests = new Map<string, Digest>();
  for (const spec of specs) {
    const codec = codecFor(spec);
    const hashes: [string, string][] = [];
    for await (const docs of readTable(source, spec, userId)) {
      for (const doc of docs) {
        hashes.push([documentId(codec, doc) ?? "(no id)", documentHash(doc)]);
      }
    }
    digests.set(spec.convex, tableDigest(hashes));
  }
  return digests;
};
