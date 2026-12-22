import { act } from "react";

/** Lets lazy code and effects run until `check` holds, however busy the machine is. */
export const until = async (check: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 400 && !check(); tries += 1) {
    await act(() => Bun.sleep(5));
  }
};

/** The search box and its buttons have their code and answer events. */
export const searchReady = (container: ParentNode): Promise<void> =>
  until(() => container.querySelector("[data-effect-state]") === null);
