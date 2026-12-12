FROM --platform=linux/amd64 oven/bun:1.4.5-alpine AS build
WORKDIR /build
COPY apps/core-worker/fetcher/package.json apps/core-worker/fetcher/bun.lock ./
RUN bun install --frozen-lockfile --production
# Only these files: the rest of the protocol imports @teak/shared, which
# this image doesn't install.
COPY packages/shared/article.ts packages/shared/
COPY packages/shared/files/ssrf.ts packages/shared/files/mediaTypes.ts packages/shared/files/storage.ts packages/shared/files/pageArchive.ts packages/shared/files/limits.ts packages/shared/files/
COPY apps/core-worker/src/protocol/remoteAsset.ts apps/core-worker/src/protocol/linkPage.ts apps/core-worker/src/protocol/rendering.ts apps/core-worker/src/protocol/staticHtml.ts apps/core-worker/src/protocol/
COPY apps/core-worker/src/http/safeFetch.ts apps/core-worker/src/http/
COPY apps/core-worker/src/userAgent.ts apps/core-worker/src/
# The page archive and article parser: the Worker only moves their bytes.
COPY apps/core-worker/src/pageArchive/inline.ts apps/core-worker/src/pageArchive/css.ts apps/core-worker/src/pageArchive/html.ts apps/core-worker/src/pageArchive/textOnly.ts apps/core-worker/src/pageArchive/articleParse.ts apps/core-worker/src/pageArchive/
COPY apps/core-worker/fetcher/src apps/core-worker/fetcher/src
# pinnedFetch needs Bun 1.4.3+ (fetch with tls.serverName and proxy: false).
RUN bun build apps/core-worker/fetcher/src/server.ts --compile --minify --target=bun-linux-x64-musl --outfile /build/fetcher

FROM --platform=linux/amd64 alpine:3.24.2
# The compiled Bun binary links libstdc++ and libgcc, and carries its own
# root certificates for verifying upstream servers.
RUN apk add --no-cache libstdc++ libgcc \
  && addgroup -S -g 10001 fetcher \
  && adduser -S -D -H -u 10001 -G fetcher fetcher
COPY --from=build /build/fetcher /usr/local/bin/fetcher
USER 10001:10001
ENV PORT=8080 NODE_ENV=production
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/fetcher"]
