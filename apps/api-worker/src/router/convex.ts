import { internal } from "@teak/convex/_generated/api";
import { getFunctionName } from "convex/server";
import { callConvexRpc } from "../copy/run";

// What the routing table and the move job ask Convex
// (`packages/convex/accountMove.ts`), through its workflow RPC gateway.

export interface ConvexSource {
  secret: string;
  siteUrl: string;
}

/** The Convex owner of a WorkOS user, if Convex has one. */
export const findConvexAccount = (source: ConvexSource, workosUserId: string) =>
  callConvexRpc<{ moved: boolean; teakUserId: string } | null>(source, {
    kind: "query",
    name: getFunctionName(internal.accountMove.findAccount),
    args: { workosUserId },
  });

export interface ConvexAccountsPage {
  accounts: {
    moved: boolean;
    teakUserId: string;
    workosUserId: string | null;
  }[];
  continueCursor: string;
  isDone: boolean;
}

/** One page of every Convex account, for the backfill. */
export const listConvexAccounts = (
  source: ConvexSource,
  cursor: string | null,
  numItems: number
) =>
  callConvexRpc<ConvexAccountsPage>(source, {
    kind: "query",
    name: getFunctionName(internal.accountMove.listAccountsPage),
    args: { paginationOpts: { cursor, numItems } },
  });

export interface ConvexMoveFacts {
  filesKeyPrefix: string;
  moved: boolean;
  vectorNamespace: string | null;
  workosUserId: string | null;
}

/** What the move checks: the account, and where its objects and vectors live. */
export const convexMoveFacts = (source: ConvexSource, teakUserId: string) =>
  callConvexRpc<ConvexMoveFacts | null>(source, {
    kind: "query",
    name: getFunctionName(internal.accountMove.moveFacts),
    args: { teakUserId },
  });

/** After a rolled-back move: Convex starts these cards over if still unfinished. */
export const restartConvexCards = (
  source: ConvexSource,
  teakUserId: string,
  cardIds: string[]
) =>
  callConvexRpc<string[]>(source, {
    kind: "mutation",
    name: getFunctionName(internal.accountMove.restartUnfinishedCards),
    args: { teakUserId, cardIds },
  });

/** Sets Convex's moved marker, or takes it back. */
export const setConvexMoved = (
  source: ConvexSource,
  teakUserId: string,
  moved: boolean
) =>
  callConvexRpc<{ movedToCloudflareAt: number | null; teakUserId: string }>(
    source,
    {
      kind: "mutation",
      name: getFunctionName(internal.accountMove.setMovedToCloudflare),
      args: { teakUserId, moved },
    }
  );
