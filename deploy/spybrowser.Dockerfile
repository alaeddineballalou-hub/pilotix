# AI Spy's browser box (deploy/docker-compose.yml › spybrowser; packages/core/src/spy-browser.ts): a small Linux with
# Node, Playwright's browser server and only the browser it needs (Chromium without a screen, « headless shell ») with
# its system packages. Playwright's own image holds three browsers: 3.7 GB on disk (GitHub, 3 Dec 2026).
# Its network has no way out: the pages it opens reach the internet only through the spy guard (spyguard), and only
# during a read. The same Playwright version as the spy reader's (packages/core/package.json), or they cannot talk:
# deploy/spybrowser/package*.json and the reader's are checked equal (packages/core/src/test/spybrowser.test.ts).
FROM node:22-bookworm-slim
WORKDIR /opt/spy
# the exact package of deploy/spybrowser/package-lock.json (its checksum), no install script run
COPY deploy/spybrowser/package.json deploy/spybrowser/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force
# the browser this Playwright version was made with (its number is inside the package), and the system packages it needs
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/spy/browsers
RUN node node_modules/playwright-core/cli.js install --with-deps --only-shell chromium \
  && rm -rf /var/lib/apt/lists/* /root/.cache /root/.npm /tmp/*
# Node's own user, no rights; the box's own files are read only (docker-compose.yml): Chrome writes in /tmp only, a
# memory disk emptied at each restart
USER node
ENV HOME=/tmp
EXPOSE 3000
# one read at a time (the spy reader asks for one Chrome without a screen per read, closed after it)
CMD ["node", "/opt/spy/node_modules/playwright-core/cli.js", "run-server", "--host", "0.0.0.0", "--port", "3000", "--path", "/spy", "--max-clients", "1"]
