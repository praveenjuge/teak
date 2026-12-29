# Teak

Teak is a private library for links, notes, images, recordings, videos, documents, quotes and color palettes. Save a screenshot on your phone and find it on your computer by color, by the words in the image or by describing what you remember.

[![Website](https://img.shields.io/badge/Website-teakvault.com-2563eb?style=for-the-badge)](https://teakvault.com)
[![Docs](https://img.shields.io/badge/Docs-Read-22c55e?style=for-the-badge)](https://teakvault.com/docs/)
[![Agent skill](https://img.shields.io/badge/Skills.sh-Teak-111827?style=for-the-badge)](https://skills.sh/praveenjuge/teak)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)](LICENSE)

![Teak](https://teakvault.com/hero-image.png)

## Get Teak

| Platform | What you can do | Get started |
|----------|---|---|
| Web | Browse and edit your synced library | [Open app](https://teakvault.com/app) |
| Mac | Capture your screen or save pages from Safari | [Mac App Store](https://apps.apple.com/us/app/teak-save-inspirations/id6756574989?platform=mac&mt=12) |
| iOS | Save from the share sheet on iPhone or iPad | [App Store](https://apps.apple.com/us/app/teak-save-inspirations/id6756574989) |
| Android | Share files with Teak and upload them in the background | [Google Play](https://play.google.com/store/apps/details?id=com.praveenjuge.teak) |
| Browser | Save the current page in one click | [Chrome](https://chromewebstore.google.com/detail/teak/negnmfifahnnagnbnfppmlgfajngdpob) |
| Raycast | Save and search from your keyboard | [Install](https://www.raycast.com/praveenjuge/teak-raycast) |
| ChatGPT & Codex | Save and search cards from a conversation | [Plugin](https://chatgpt.com/plugins/plugin_asdk_app_6b1fe9bdbc248191a5f72b53e1801136) |
| Claude | Save and search cards from a conversation | [Plugin](https://claude.ai/directory/teak) |
| CLI | Save, search, and manage cards from your terminal | `npm i -g teak-cli` |
| Agent skill | Give agents instructions for the CLI, API, MCP and SDK | [Skills.sh](https://skills.sh/praveenjuge/teak) · `npx skills add praveenjuge/teak --skill teak` |
| API & MCP | Connect scripts and AI clients to your library | [API docs](https://teakvault.com/docs/api) |

## Monorepo

```text
teak/
├── apps/
│   ├── web/           # Web app (Effect UI on Cloudflare Workers)
│   ├── apple/         # Native iPhone, iPad and Mac app with its Safari extension
│   ├── android/       # Native Android app
│   ├── extension/     # Chrome and Firefox extension (WXT)
│   ├── raycast/       # Raycast extension
│   ├── cli/           # npm command line client
│   ├── docs/          # Website and documentation (Blume)
│   └── backend/       # The Cloudflare Worker behind every app: public API and MCP server, files, card processing and Save by email
├── packages/
│   ├── shared/        # Shared TypeScript and the app API contract
│   ├── sdk/           # teak-sdk, the public TypeScript client
│   └── i18n/          # Message catalogs for the web app and extension
├── e2e/               # End-to-end suite
└── .agents/           # Guides and skills for coding agents
```

See [Architecture](https://teakvault.com/docs/architecture) for how the apps connect to the backend.

## Docs

[View docs](https://teakvault.com/docs/) · [Local development](https://teakvault.com/docs/development) · [Testing](https://teakvault.com/docs/testing) · [Self-hosting](https://teakvault.com/docs/self-hosting)

## License

Teak uses the [MIT license](LICENSE).
