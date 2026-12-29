import { WEB_APP_URL } from "./app-entry";
import {
  APP_STORE_URL,
  CHATGPT_PLUGIN_URL,
  CHROME_STORE_URL,
  CLAUDE_PLUGIN_URL,
  FIREFOX_ADDONS_URL,
  MAC_APP_STORE_URL,
  PLAY_STORE_URL,
  RAYCAST_STORE_URL,
  SKILLS_URL,
} from "./app-links";

export interface Picture {
  alt: string;
  class: string;
  height: number;
  /** Draws a phone's edge around the picture. */
  phone?: boolean;
  src: string;
  width: number;
}

/** Apple and Google ask for their own badge, unchanged, on a download link. */
interface Badge {
  alt: string;
  height: number;
  src: string;
  width: number;
}

export interface TileLink {
  badge?: Badge;
  href: string;
  icon?: string;
  /** The icon is black, so dark mode inverts it. */
  iconInverts?: boolean;
  label: string;
}

export interface Tile {
  backdrop: "meadow" | "plain" | "terminal";
  copy: string;
  links: TileLink[];
  name: string;
  pictures: Picture[];
  size: "half" | "third" | "wide";
}

const appStoreBadge = (alt: string): Badge => ({
  src: "/badges/app-store.svg",
  alt,
  width: 140,
  height: 47,
});

/** `bun run screenshots docs apps-page` makes the pictures in /apps-page. */
export const TILES: Tile[] = [
  {
    name: "Mac",
    copy: "Quick Capture takes notes, quotes, files, and audio from anywhere on your Mac.",
    size: "wide",
    backdrop: "meadow",
    pictures: [
      {
        src: "/apps-page/mac.webp",
        alt: "A Teak library in the Mac app",
        class: "picture-mac",
        width: 1560,
        height: 975,
      },
      {
        src: "/apps-page/quick-capture.webp",
        alt: "The Quick Capture window, ready for a note, a link or a file",
        class: "picture-capture",
        width: 700,
        height: 350,
      },
    ],
    links: [
      {
        label: "Mac App Store",
        href: MAC_APP_STORE_URL,
        badge: appStoreBadge("Download Teak on the Mac App Store"),
      },
    ],
  },
  {
    name: "iPhone and iPad",
    copy: "Save photos, voice notes, and links from the share sheet.",
    size: "third",
    backdrop: "meadow",
    pictures: [
      {
        src: "/apps-page/iphone.webp",
        alt: "Teak in the iPhone share sheet while saving a page from Safari",
        class: "picture-iphone",
        phone: true,
        width: 480,
        height: 1043,
      },
    ],
    links: [
      {
        label: "App Store",
        href: APP_STORE_URL,
        badge: appStoreBadge("Download on the App Store"),
      },
    ],
  },
  {
    name: "Android",
    copy: "Share from any app, or select text and choose Save to Teak.",
    size: "third",
    backdrop: "meadow",
    pictures: [
      {
        src: "/apps-page/android.webp",
        alt: "A Teak library in the Android app",
        class: "picture-android",
        phone: true,
        width: 480,
        height: 1077,
      },
    ],
    links: [
      {
        label: "Google Play",
        href: PLAY_STORE_URL,
        badge: {
          src: "/badges/google-play.svg",
          alt: "Get it on Google Play",
          width: 135,
          height: 40,
        },
      },
    ],
  },
  {
    name: "Chrome, Firefox and Safari",
    copy: "Save the page you're on in one click. Safari's extension comes with the Mac app.",
    size: "wide",
    backdrop: "meadow",
    pictures: [
      {
        src: "/apps-page/extension.webp",
        alt: "The browser extension's popup after saving an article, with its tags and a note",
        class: "picture-extension",
        width: 1376,
        height: 856,
      },
    ],
    links: [
      {
        label: "Chrome",
        href: CHROME_STORE_URL,
        icon: "/platform-icons/chrome.svg",
      },
      {
        label: "Firefox",
        href: FIREFOX_ADDONS_URL,
        icon: "/platform-icons/firefox.svg",
      },
      {
        label: "Safari",
        href: MAC_APP_STORE_URL,
        icon: "/platform-icons/safari.svg",
      },
    ],
  },
  {
    name: "Raycast",
    copy: "Search cards and save your clipboard without leaving the keyboard.",
    size: "half",
    backdrop: "meadow",
    pictures: [
      {
        src: "/apps-page/raycast.webp",
        alt: "Searching Teak cards in Raycast",
        class: "picture-raycast",
        width: 960,
        height: 607,
      },
    ],
    links: [
      {
        label: "Install",
        href: RAYCAST_STORE_URL,
        icon: "/platform-icons/raycast.svg",
      },
    ],
  },
  {
    name: "Web app",
    copy: "Search, write notes, and drop in files from any browser.",
    size: "half",
    backdrop: "meadow",
    pictures: [
      {
        src: "/home-showcase/library-web.webp",
        alt: "A Teak library in a web browser",
        class: "picture-web",
        width: 1600,
        height: 1001,
      },
    ],
    links: [{ label: "Open", href: WEB_APP_URL, icon: "/icon.png" }],
  },
  {
    name: "ChatGPT and Claude",
    copy: "Ask for something you saved, and save from the chat.",
    size: "half",
    backdrop: "plain",
    pictures: [
      {
        src: "/apps-page/assistant.webp",
        alt: "An AI assistant answering with cards it found in a Teak library",
        class: "picture-assistant",
        width: 960,
        height: 597,
      },
    ],
    links: [
      {
        label: "ChatGPT",
        href: CHATGPT_PLUGIN_URL,
        icon: "/platform-icons/chatgpt.svg",
        iconInverts: true,
      },
      {
        label: "Claude",
        href: CLAUDE_PLUGIN_URL,
        icon: "/platform-icons/claude.svg",
      },
    ],
  },
  {
    name: "Command line",
    copy: "Save, search, and manage cards from any terminal.",
    size: "half",
    backdrop: "terminal",
    pictures: [
      {
        src: "/apps-page/command-line.webp",
        alt: "Adding a link and searching cards with the teak command",
        class: "picture-terminal",
        width: 1376,
        height: 802,
      },
    ],
    links: [
      {
        label: "Read docs",
        href: "/docs/cli",
        icon: "/platform-icons/npm.svg",
      },
    ],
  },
];

export interface DeveloperTool {
  copy: string;
  href: string;
  icon: string;
  iconInverts?: boolean;
  name: string;
  snippet: string;
}

export const DEVELOPER_TOOLS: DeveloperTool[] = [
  {
    name: "MCP",
    copy: "For any other AI assistant.",
    href: "/docs/mcp",
    icon: "/platform-icons/mcp.svg",
    iconInverts: true,
    snippet: "https://teakvault.com/mcp",
  },
  {
    name: "Agent skill",
    copy: "Teach coding agents to use Teak.",
    href: SKILLS_URL,
    icon: "/platform-icons/skills-sh.svg",
    iconInverts: true,
    snippet: "npx skills add praveenjuge/teak --skill teak",
  },
  {
    name: "REST API",
    copy: "Create, search, and update cards with an API key.",
    href: "/docs/api",
    icon: "/platform-icons/openapi.svg",
    snippet:
      'curl https://teakvault.com/api/v1/cards -H "Authorization: Bearer $TEAK_API_KEY"',
  },
];
