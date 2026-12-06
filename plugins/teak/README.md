# Teak for Claude

Teak is a personal knowledge hub for links, images, videos, audio, documents, notes, quotes and color palettes. This plugin connects Claude to your Teak library through Teak's remote MCP server, so you can save things while you talk with Claude and find them again later.

## Features

- **Search** by words, meaning and qualifiers such as `tag:design`, `type:link`, `site:github.com` and `is:fav`.
- **Save** links, notes and quotes with tags. A link you already have moves to the top instead of being copied.
- **Organize** with tags, folders, favorites and archive.
- **See your cards** as a grid with images, palettes and links back to Teak, in Claude apps that show MCP Apps.
- **Commands**: `/teak:save`, `/teak:search` and `/teak:recent`.
- **A skill** that picks the right Teak tool for each request and asks before deleting anything.

## Installation

In Claude Code:

```text
/plugin marketplace add praveenjuge/teak
/plugin install teak@teak
```

On claude.ai, Claude Desktop or Claude mobile, add Teak from the connectors directory, or as a custom connector with the URL `https://teakvault.com/mcp`.

## Configuration

Nothing to configure. The first Teak tool call opens Teak's sign-in page; approve the connection there. Revoke it any time in Teak under Settings → Security → Connected apps. You need a Teak account; the free plan holds 200 cards.

## Examples

1. "Save https://www.smashingmagazine.com/2024/05/variable-fonts/ to Teak with the tag typography."
2. "What did I save about onboarding flows last month?"
3. "/teak:search tag:inspiration type:image"
4. "Show my favorite color palettes and suggest one for a calm dashboard."
5. "/teak:recent 20", then "Put the three design articles into a folder called Redesign."

## What the plugin sends and runs

No local code. The plugin points Claude at one remote MCP server, `https://teakvault.com/mcp`, run by Teak, and Claude sends it the tool calls you ask for with your Teak sign-in token. Card images load from `files.teakvault.com`. Nothing is sent anywhere else.

## Privacy Policy

Teak's [privacy policy](https://teakvault.com/docs/privacy-policy) covers what Teak stores, for how long, who it's shared with, and how to delete your account. Questions: hello@praveenjuge.com.

## Support

Email hello@praveenjuge.com or open an issue at https://github.com/praveenjuge/teak/issues. Docs: https://teakvault.com/docs/mcp.

## License

MIT
