import { WORDMARK_PATHS } from "./wordmarkShapes";

export const wordmarkPaths = () =>
  WORDMARK_PATHS.map(({ d, evenOdd }) =>
    evenOdd ? (
      <path clipRule="evenodd" d={d} fillRule="evenodd" key={d} />
    ) : (
      <path d={d} key={d} />
    )
  );
