FROM node:26-alpine AS bot
WORKDIR /bot
COPY --from=discord package.json package-lock.json tsconfig.json ./
RUN npm ci --no-audit --no-fund
COPY --from=discord src ./src
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM mcr.microsoft.com/playwright:v1.64.1-noble
WORKDIR /suite
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=bot /bot /bot
COPY playwright.config.mjs *.spec.mjs support.mjs ./
ENV HOME=/tmp
CMD ["npm", "test"]
