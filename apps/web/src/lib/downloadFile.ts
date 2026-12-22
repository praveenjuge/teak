/**
 * Downloads a signed file, as `name` if given. An anchor click isn't stopped
 * by the popup blocker after a request, as `window.open` is.
 */
export function downloadFile(url: string, name?: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.rel = "noopener";
  if (name) {
    anchor.download = name;
  } else {
    anchor.target = "_blank";
  }
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
