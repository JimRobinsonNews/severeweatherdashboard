FROM node:20-alpine
WORKDIR /app

# Patch base-image OS packages — the pipeline's vuln scanner blocks on CRITICAL CVEs
RUN apk upgrade --no-cache

# Native deps required by the canvas npm package (used for GIF generation)
RUN apk add --no-cache \
    build-base \
    python3 \
    cairo-dev \
    pango-dev \
    jpeg-dev \
    giflib-dev \
    librsvg-dev \
    pixman-dev

# Fonts + fontconfig so node-canvas can draw text (GIF timestamp/attribution labels);
# without any fonts the label boxes render empty.
RUN apk add --no-cache fontconfig ttf-dejavu && fc-cache -f

COPY package*.json ./
# The runtime only needs `node`; remove the base image's bundled npm afterwards so its
# vendored deps (e.g. tar) don't trip the pipeline's CRITICAL-CVE image scan.
RUN npm ci --only=production \
    && npm cache clean --force \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

COPY . .
EXPOSE 3000
CMD ["node", "server.js"]
