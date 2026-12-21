# NextPrintShare Linux Verification and Deployment Container
FROM node:22-bookworm-slim

# Install CUPS, SANE, Avahi, and runtime utilities
RUN apt-get update && apt-get install -y --no-install-recommends \
    cups \
    cups-client \
    sane \
    sane-utils \
    avahi-daemon \
    avahi-utils \
    libcups2-dev \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Skip Electron binary downloads during Linux server container build
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

# Copy all workspace package manifests for reproducible npm ci
COPY package*.json ./
COPY packages/common/package*.json ./packages/common/
COPY packages/server/package*.json ./packages/server/
COPY packages/web/package*.json ./packages/web/
COPY packages/host-desktop/package*.json ./packages/host-desktop/
COPY packages/client-desktop/package*.json ./packages/client-desktop/

# Install dependencies cleanly
RUN npm ci --omit=optional

# Copy source code (filtered by .dockerignore)
COPY . .

# Build packages
RUN npm --workspace=@nextprintshare/common run build \
    && npm --workspace=@nextprintshare/web run build \
    && npm --workspace=@nextprintshare/server run build

# Prepare writable data/upload directories and drop root privileges
RUN useradd --system --create-home --shell /usr/sbin/nologin nps \
    && mkdir -p /app/data /app/uploads \
    && chown -R nps:nps /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=54321 \
    NEXTPRINTSHARE_DATA_DIR=/app/data

USER nps

EXPOSE 54321 631

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS http://127.0.0.1:54321/ >/dev/null || exit 1

CMD ["node", "packages/server/dist/index.js"]
