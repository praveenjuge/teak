import {
  APP_STORE_URL,
  CHROME_STORE_URL,
  FIREFOX_ADDONS_URL,
  MAC_APP_STORE_URL,
  PLAY_STORE_URL,
} from "./app-links";

/** What the Apps page's main button says and opens on each device. */
export const GET_TEAK = {
  ios: { label: "Get Teak for iPhone", href: APP_STORE_URL },
  ipad: { label: "Get Teak for iPad", href: APP_STORE_URL },
  mac: { label: "Get Teak for Mac", href: MAC_APP_STORE_URL },
  android: { label: "Get Teak for Android", href: PLAY_STORE_URL },
  chrome: { label: "Add Teak to Chrome", href: CHROME_STORE_URL },
  firefox: { label: "Add Teak to Firefox", href: FIREFOX_ADDONS_URL },
};

/**
 * Runs right after the button, so its label never changes in view. A device
 * without an app keeps the button as written ("Start free").
 * `?platform=android` shows another device's button.
 */
export function getTeakScript() {
  return `(() => {
  const link = document.querySelector("a[data-get-teak]");
  const buttons = ${JSON.stringify(GET_TEAK)};
  const detect = () => {
    const wanted = new URLSearchParams(location.search).get("platform");
    if (wanted && Object.hasOwn(buttons, wanted)) return wanted;
    const ua = navigator.userAgent;
    const platform = navigator.userAgentData?.platform ?? navigator.platform;
    if (/iPhone|iPod/.test(ua)) return "ios";
    // iPadOS reports itself as a Mac, so touch support tells them apart.
    if (/iPad/.test(ua) || (/mac/i.test(platform) && navigator.maxTouchPoints > 1)) return "ipad";
    if (/Android/i.test(ua)) return "android";
    if (/mac/i.test(platform)) return "mac";
    if (/Firefox\\//.test(ua)) return "firefox";
    const brands = navigator.userAgentData?.brands ?? [];
    return brands.some(({ brand }) => /Chromium|Google Chrome/.test(brand)) ? "chrome" : "";
  };
  const button = buttons[detect()];
  if (!link || !button) return;
  link.textContent = button.label;
  link.href = button.href;
  // Else a signed-in visitor's link is pointed back at the web app.
  link.removeAttribute("data-app-entry");
})();`;
}
