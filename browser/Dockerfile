# The browser beside the box (README.md): Chromium with a screen, and service.mjs. A container of its own, so that what
# a web page could do to a browser stays in it: nothing of the box, no folder of the machine, only its profile in /data.
# compose.yaml runs it with no capabilities and a read-only file system.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/browsers BROWSER_DIR=/data HOME=/tmp
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev && npm cache clean --force
# Chromium of the version this playwright-core drives, with its libraries and fonts; Xvfb is its screen, openssl makes
# the sign-in page's certificate, poppler reads PDFs
RUN apt-get update && apt-get install -y --no-install-recommends openssl poppler-utils xvfb \
  && node node_modules/playwright-core/cli.js install --with-deps --no-shell chromium && rm -rf /var/lib/apt/lists/* /tmp/*
COPY *.mjs screen.html ./
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
VOLUME /data
EXPOSE 4450 4451
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4451/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "service.mjs"]
