import { Option } from "effect";
import { GRID_GUTTER, MAX_COLUMNS, MIN_COLUMN_WIDTH } from "./gridColumns";
import { planMasonry } from "./masonryWindow";

declare global {
  interface Window {
    /** The grid the server drew, laid out by the page's own script. */
    __teakGrid?: { readonly end: () => void; readonly grid: Element };
  }
}

const SIZES = {
  gutter: GRID_GUTTER,
  maxColumns: MAX_COLUMNS,
  minWidth: MIN_COLUMN_WIDTH,
};

/**
 * Puts a grid's cards where they belong before the browser first paints them,
 * at the heights they have in this window. Its rules sit in a style sheet
 * beside the page's, so hydrating, which rewrites every element's style, can't
 * undo them. They stop counting once the grid renders its cards placed.
 *
 * The page runs this from its source, so it may use only its arguments.
 */
const layOut = (
  grid: Element,
  plan: typeof planMasonry,
  { gutter, maxColumns, minWidth }: typeof SIZES
): (() => void) => {
  const rows = '[data-slot="masonry-layout"].card-grid-rows';
  const sheet = new CSSStyleSheet();
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  // Kept while the cards are measured again: a page that got shorter would
  // lose its scroll position.
  let tall = "";
  const place = () => {
    const width = grid.clientWidth;
    if (width === 0) {
      return;
    }
    const columns = Math.min(
      maxColumns,
      Math.max(1, Math.floor((width + gutter) / (minWidth + gutter)))
    );
    const columnWidth = Math.max(0, (width + gutter) / columns - gutter);
    const cells = `${rows}{display:block;overflow:clip;overflow-clip-margin:12px}${rows}>*{visibility:visible;position:absolute;top:0;left:0;width:${columnWidth}px}`;
    sheet.replaceSync(cells + tall);
    const heights = new Map(
      [...grid.children].map((cell) => [
        cell.getAttribute("data-masonry-key") ?? "",
        Math.round(cell.getBoundingClientRect().height * 64) / 64,
      ])
    );
    const { height, placements } = plan({
      columns,
      estimate: columnWidth,
      gutter,
      heightOf: (key) => heights.get(key),
      keys: [...heights.keys()],
      rtl: getComputedStyle(grid).direction === "rtl",
      width,
    });
    const placed = [...placements].map(
      ([key, { left, top }]) =>
        `${rows}>[data-masonry-key=${JSON.stringify(key)}]{transform:translate(${left}px,${top}px)}`
    );
    tall = `${rows}{height:${height}px}`;
    sheet.replaceSync(cells + tall + placed.join(""));
  };
  place();
  // The font or a picture can still change a card's height.
  const cells = new ResizeObserver(place);
  for (const cell of grid.children) {
    cells.observe(cell);
  }
  window.addEventListener("resize", place);
  return () => {
    cells.disconnect();
    window.removeEventListener("resize", place);
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (each) => each !== sheet
    );
  };
};

/** Whether this load had had its one go at scrolling back. */
let scrolledBack = false;

/** Lays the cards out until the grid renders them placed, or this is ended. */
export const layOutFirst = (grid: Element) => {
  const drawn = window.__teakGrid;
  window.__teakGrid = undefined;
  if (drawn?.grid === grid) {
    // The page's script laid this grid out, so it had this load's go.
    scrolledBack = true;
    return drawn.end;
  }
  drawn?.end();
  const end = layOut(grid, planMasonry, SIZES);
  // A page whose screen streamed as loading had no grid for the page's own
  // script to scroll back: this is the first moment it can.
  restoreScroll();
  return end;
};

const SCROLL_KEY = "teak:grid-scroll";

/**
 * Notes where the page is scrolled to, for its next load. Without storage the
 * router scrolls it once the app runs.
 */
export const keepScroll = Option.liftThrowable(() =>
  sessionStorage.setItem(
    SCROLL_KEY,
    JSON.stringify([window.location.href, window.scrollY])
  )
);

/**
 * Where a reloaded page goes back to: the position it kept for this URL, while
 * it is still at the top and this is not a fresh navigation. The page runs this
 * from its source too, so it may use only its arguments.
 */
export const keptScroll = (
  read: () => string | null,
  href: string,
  scrolled: number,
  navigation: string | undefined
): number | undefined => {
  // eslint-disable-next-line teak/no-promise-code -- The page runs this function's source, so it can't reach for Effect.
  try {
    const kept: unknown = JSON.parse(read() ?? "");
    if (!Array.isArray(kept)) {
      return;
    }
    const [keptHref, y] = kept as [unknown, unknown];
    if (
      keptHref !== href ||
      scrolled !== 0 ||
      navigation === "navigate" ||
      typeof y !== "number" ||
      y <= 0
    ) {
      return;
    }
    return y;
  } catch {
    return;
  }
};

/** This load's navigation entry, typed the way gridTiming.ts reads it. */
const navigationEntry = (): PerformanceNavigationTiming | undefined =>
  performance.getEntriesByType("navigation")[0] as
    PerformanceNavigationTiming | undefined;

/**
 * Scrolls a reloaded page back. The router does so too, but only once the app
 * runs, so the page would show its top until then; a page that streamed as
 * loading has no grid to scroll yet, and takes its go when the grid arrives.
 */
export const restoreScroll = () => {
  if (scrolledBack) {
    return;
  }
  scrolledBack = true;
  const loaded = navigationEntry();
  // Another page was loaded, and a link in it led here: start at the top.
  if (loaded?.name !== window.location.href) {
    return;
  }
  const y = keptScroll(
    () => sessionStorage.getItem(SCROLL_KEY),
    window.location.href,
    window.scrollY,
    loaded.type
  );
  if (y !== undefined) {
    window.scrollTo(0, y);
  }
};

/**
 * The same, for the page to run before its first paint. The router does so
 * too, but only once the app runs, so the page would show its top until then.
 */
const RESTORE_SCROLL = `(()=>{const y=(${keptScroll})(()=>sessionStorage.getItem("teak:grid-scroll"),location.href,scrollY,performance.getEntriesByType("navigation")[0]?.type);if(y!==undefined)scrollTo(0,y)})()`;

/**
 * Has the pictures and site icons on the screen in the page's first paint when
 * the browser has them cached. Lazy ones, and ones decoded on the side, come a
 * few frames after it. Runs from its source too.
 */
const showPictures = (grid: Element) => {
  for (const image of grid.querySelectorAll("img")) {
    // Hides the browser's broken picture until the app takes over.
    image.addEventListener("error", () => {
      image.dataset.broken = "";
    });
    const { bottom, top } = image.getBoundingClientRect();
    if (top < window.innerHeight && bottom > 0) {
      image.decoding = "sync";
      image.loading = "eager";
    }
  }
};

const SIZES_SOURCE = `{${Object.entries(SIZES)
  .map(([name, size]) => `${name}:${size}`)
  .join()}}`;

/**
 * The same, for the page to run on the server's HTML. A bundler that keeps
 * names wraps functions in `__name`, which the page doesn't have.
 */
export const LAY_OUT_GRID = `(()=>{const __name=(f)=>f;const grid=document.querySelector('[data-slot="masonry-layout"].card-grid-rows');if(!grid)return;window.__teakGrid={grid,end:(${layOut})(grid,${planMasonry},${SIZES_SOURCE})};${RESTORE_SCROLL};(${showPictures})(grid)})()`;
