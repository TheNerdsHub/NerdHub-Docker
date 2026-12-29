FROM node:26-alpine
RUN apk add --no-cache openssl
WORKDIR /fixtures
COPY certificates.sh server.mjs igdb.mjs steamgriddb.mjs ./
CMD ["node", "/fixtures/server.mjs"]
