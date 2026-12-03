FROM node:22-alpine AS build
WORKDIR /app
# the exact versions of package-lock.json (every package and the packages they use), no install scripts run: a new
# release of any package never reaches the server without a commit that changes the lock
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/core/package.json packages/core/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace @pilotix/shared --workspace @pilotix/core --workspace @pilotix/server --include-workspace-root=false --ignore-scripts --no-audit --no-fund
COPY packages/shared packages/shared
COPY packages/core packages/core
COPY apps/server apps/server
RUN npm run build -w @pilotix/shared && npm run build -w @pilotix/core && npm run build -w @pilotix/server

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
# S-15d: the git sha that goes live (deploy/install.sh › docker-compose.yml › build args); empty: the package version
ARG APP_VERSION=
ENV APP_VERSION=$APP_VERSION
COPY --from=build /app /app
# the planned posts' videos (a volume in deploy/docker-compose.yml): the server's own folder. AI Spy's socket folders
# (/run/spy: the spy reader's door for the server; /run/spyctl: the spy guard's control line): its user's, so the
# shared folders start as its own (docker-compose.yml › spysock, spyctl)
RUN mkdir -p /data/media /run/spy /run/spyctl && chown node:node /data/media /run/spy /run/spyctl
USER node
EXPOSE 3000
CMD ["sh", "-c", "node apps/server/dist/migrate.js && node apps/server/dist/main.js"]
