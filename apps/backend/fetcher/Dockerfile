FROM --platform=linux/amd64 oven/bun:1.5.0-alpine AS build
WORKDIR /build
COPY apps/backend/fetcher/package.json apps/backend/fetcher/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY packages/shared/text/article.ts packages/shared/text/cutText.ts packages/shared/text/
COPY packages/shared/files/ssrf.ts packages/shared/files/mediaTypes.ts packages/shared/files/storage.ts packages/shared/files/pageArchive.ts packages/shared/files/limits.ts packages/shared/files/
COPY apps/backend/src/protocol/remoteAsset.ts apps/backend/src/protocol/linkPage.ts apps/backend/src/protocol/rendering.ts apps/backend/src/protocol/staticHtml.ts apps/backend/src/protocol/
COPY apps/backend/src/http/safeFetch.ts apps/backend/src/http/
COPY apps/backend/src/userAgent.ts apps/backend/src/
COPY apps/backend/src/pageArchive/inline.ts apps/backend/src/pageArchive/css.ts apps/backend/src/pageArchive/html.ts apps/backend/src/pageArchive/textOnly.ts apps/backend/src/pageArchive/articleParse.ts apps/backend/src/pageArchive/rasterDataUri.ts apps/backend/src/pageArchive/
COPY apps/backend/fetcher/src apps/backend/fetcher/src
# pinnedFetch needs Bun 1.4.3+ (fetch with tls.serverName and proxy: false).
RUN bun build apps/backend/fetcher/src/server.ts --compile --trim --minify --target=bun-linux-x64-musl --outfile /build/fetcher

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
