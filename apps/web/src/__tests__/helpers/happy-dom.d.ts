/** The simulated browser's own handle, on the window of a unit test. */
interface Window {
  readonly happyDOM: {
    readonly waitUntilComplete: () => Promise<void>;
  };
}
