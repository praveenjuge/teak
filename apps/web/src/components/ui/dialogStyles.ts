// Effect UI places the portal in the top layer and keeps it mounted until
// the popup's transition finishes. Keep the backdrop on the same timeline.
export const dialogBackdrop =
  "fixed inset-0 transition-opacity duration-200 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none";
export const dialogViewport = "fixed inset-0 grid place-items-center p-4";
export const dialogPopup =
  "bg-background fallback:shadow-lg relative w-full rounded-2xl border outline-none transition-[opacity,scale] duration-200 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none";
