FROM node:24-bookworm-slim

RUN apt-get update && apt-get install --no-install-recommends -y ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /odds/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/app ./app
COPY web/lib ./lib
COPY web/public ./public
COPY web/tsconfig.json ./
COPY scripts/position-service-proxy.ts ./proxy.ts
COPY scripts /odds/scripts

ARG NEXT_PUBLIC_ODDS_DEVNET_POSITION_PROGRAM
ARG NEXT_PUBLIC_ODDS_LOCAL_TPSL=1
ARG NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS=1
ARG NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS=1
ARG NEXT_PUBLIC_ODDS_RESTING_LIMITS=0
ENV NEXT_PUBLIC_ODDS_WALLET_NETWORK=devnet \
    NEXT_PUBLIC_ODDS_DEVNET_POSITION_PROGRAM=${NEXT_PUBLIC_ODDS_DEVNET_POSITION_PROGRAM} \
    NEXT_PUBLIC_ODDS_LOCAL_TPSL=${NEXT_PUBLIC_ODDS_LOCAL_TPSL} \
    NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS=${NEXT_PUBLIC_ODDS_LOCAL_THESIS_EXITS} \
    NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS=${NEXT_PUBLIC_ODDS_LOCAL_SCENARIOS} \
    NEXT_PUBLIC_ODDS_RESTING_LIMITS=${NEXT_PUBLIC_ODDS_RESTING_LIMITS} \
    NEXT_TELEMETRY_DISABLED=1

RUN npm run build && chown -R node:node /odds/web/.next
USER node
EXPOSE 8080
WORKDIR /odds
CMD ["node", "scripts/run-position-service.mjs"]
