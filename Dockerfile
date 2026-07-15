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

COPY package*.json ./
RUN npm ci --only=production

COPY . .
EXPOSE 3000
CMD ["node", "server.js"]
