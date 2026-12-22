import type { Frame, Heights } from "./gridTracker";

/** How a grid was when its page was left. */
export interface GridMemory {
  readonly frame: typeof Frame.Type;
  readonly heights: typeof Heights.Type;
  readonly visible: number;
}

const KEPT_LISTS = 20;
const left = new Map<string, GridMemory>();

/**
 * Keeps how a list's grid was, so Back draws it as tall as it was and the
 * page can scroll to where it was left. Browser only: nothing on the server
 * writes here.
 */
export const rememberGrid = (listKey: string, memory: GridMemory) => {
  left.delete(listKey);
  left.set(listKey, memory);
  const [oldest] = left.keys();
  if (left.size > KEPT_LISTS && oldest !== undefined) {
    left.delete(oldest);
  }
};

export const rememberedGrid = (listKey: string) => left.get(listKey);
