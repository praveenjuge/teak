# Link transcripts and video facts

Vimeo videos and podcast episodes are found by what's said in them: Teak keeps Vimeo captions, or a Whisper transcript of public episode audio, as the card's transcript, and the summary and tags describe it. YouTube links get facts under the title but no transcript.

## Sub-features

- `transcript-vimeo`: captions of public or unlisted videos, any language; none for private ones.
- `transcript-podcast`: a transcript minutes after saving, from page audio, Apple Podcasts or the feed; none for Spotify or over 100 MB.
- `transcript-search`: a spoken phrase finds the card, CJK and late lines included.
- `video-facts`: Channel, Length and Uploaded under a YouTube card's title.
- `transcript-refresh`: "Refresh details" reads captions or audio again.

## How to get to it (user POV)

- Save a Vimeo or episode link, then search a phrase from it or open the card; "More" → "Refresh details".

## Driving it with e2e MCP

Preconditions: seed `link-transcripts` ([README](./README.md), "Seeding a pack") for the seeded steps; search `#scenario-link-transcripts`. Live saves need the link-fetch and media Containers (x86-64 Docker or `TEAK_DEV_CONTAINERS=1` locally); Whisper is fake without `bunx wrangler login`.

- **Spoken phrase.** "hermit crab" lists "Episode 42: Tide pools"; "velvet harbor theorem" lists "A two-hour Vimeo lecture".
- **CJK.** "こんにちは" lists "A Vimeo video with Japanese captions".
- **No transcript.** "A Spotify episode (no public audio)" has no transcript summary and no other episode's phrase finds it.
- **YouTube facts.** "A YouTube talk with channel, length and date": "Channel Example Channel", "Length 1h 2m 3s", "Uploaded Sep 14, 2026".
- **End to end.** `bun run --cwd packages/tests e2e src/web/link-states.e2e.ts` runs the spoken phrase and YouTube facts steps.
- **Live Vimeo.** Save `https://vimeo.com/76979871`; "how to make your videos" finds it; `GET /v1/cards/<id>` has `aiTranscript`, and `bun apps/cli/src/index.ts content <id>` prints it with `kind: "transcript"`.
- **Live podcast.** Save an Apple Podcasts episode (`…/id<show>?i=<episode>`): within minutes `aiTranscript` appears and the summary changes; logs show `podcast transcript` with `transcribed: true` or a reason (`no_enclosure`, `too_large`, `rate_limited`, `no_speech`, …).

## Gotchas

- YouTube serves servers no captions.
- Podcast transcripts arrive after the card looks done, with no spinner.
- Without a domain rule, `/episodes/<slug>` pages count as episodes only with `og:audio`; seeded episodes use `/podcast/` paths.
- Keyword search can't match a long CJK run (one word); meaning search may. Judge by the expected card.
- 20 episodes an hour per account; past that, "Refresh details" later.
