# The website (React app) built for this shop's address, served by Caddy with HTTPS. Caddy also forwards /api and
# /live (live updates) to the Pilotix server, so the app and its server share one address.
FROM node:22-alpine AS build
WORKDIR /app
COPY . .
# the exact versions of package-lock.json, no install scripts run (see apps/server/Dockerfile)
RUN npm ci --ignore-scripts --no-audit --no-fund
ARG DOMAIN
# S-15e2: the version that goes live (deploy/install.sh › APP_VERSION), told by the site with its errors
ARG APP_VERSION=
# S-15e2: WEB_PRIVATE_MAPS=1 makes the source maps « hidden » (apps/web/vite.config.ts); they leave the site's folder below
ENV VITE_API_URL=https://${DOMAIN} VITE_BASE=/ VITE_DEMO=0 VITE_APP_VERSION=${APP_VERSION} WEB_PRIVATE_MAPS=1
# No type check here: Pilotix CI checks the types on GitHub, and deploy.yml only puts live a version whose CI is green.
# Checking them again on the server ran out of memory (« JavaScript heap out of memory », 25 Nov 2026: two deploys
# failed) while the running app shares the same machine.
# S-15e2: the maps cost the build about 400 MB more (1.4 → 1.8 GB measured on 4 Dec 2026). If the build with them fails
# (e.g. out of memory), it runs again without them: the site still goes live, its errors just keep the minified place.
RUN npm run build:server -w @pilotix/web || { echo 'S-15e2: build with source maps failed, building without them'; WEB_PRIVATE_MAPS=0 npm run build:server -w @pilotix/web; }
# S-15e2: every map moved out of the site's folder to /maps (same paths), never served to a browser; the build stops if
# a map, or a « sourceMappingURL » line pointing to one, is still in the site
RUN sh scripts/private-maps.sh apps/web/dist /maps

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
# a configuration Caddy refuses stops the update here, while the running version keeps serving the site
# (with one copy of the server, then with two: S-01)
RUN for n in 0 1; do DOMAIN=example.com SECOND_COPY=$n caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile || exit 1; done
COPY --from=build /app/apps/web/dist /srv
# S-15e2: the site's maps, outside /srv: only deploy/Caddyfile › :8079 (the boxes' own network) hands them to the server
COPY --from=build /maps /maps
RUN if [ -n "$(find /srv -name '*.map')" ]; then echo 'a source map is in /srv'; exit 1; fi
