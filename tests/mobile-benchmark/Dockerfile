FROM node:26-alpine AS site
WORKDIR /site
RUN apk add --no-cache libwebp-tools
COPY --from=frontend public/TheNerdsStill.png artwork.png
RUN cwebp -quiet -q 75 -resize 460 0 artwork.png -o cover.webp && rm artwork.png
COPY server.mjs ./
CMD ["node", "server.mjs"]

FROM mcr.microsoft.com/playwright:v1.64.1-noble AS runner
WORKDIR /suite
COPY --from=suite package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY run.mjs ./
ENV HOME=/tmp
CMD ["node", "run.mjs"]
