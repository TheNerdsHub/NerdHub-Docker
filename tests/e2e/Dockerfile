FROM mcr.microsoft.com/playwright:v1.64.1-noble
WORKDIR /suite
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY --from=bot /app /bot
COPY playwright.config.mjs *.spec.mjs support.mjs ./
ENV HOME=/tmp
CMD ["npm", "test"]
