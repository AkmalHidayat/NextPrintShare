# NextPrintShare Linux Verification and Deployment Container
FROM node:22-bookworm-slim

# Install CUPS, SANE, Avahi, and build tools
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

# Copy package configurations
COPY package*.json ./
COPY packages/common/package*.json ./packages/common/
COPY packages/server/package*.json ./packages/server/
COPY packages/web/package*.json ./packages/web/

# Install dependencies
RUN npm install --omit=optional

# Copy source code
COPY . .

# Build packages
RUN npm --workspace=@nextprintshare/common run build
RUN npm --workspace=@nextprintshare/web run build
RUN npm --workspace=@nextprintshare/server run build

EXPOSE 54321 631

CMD ["npm", "--workspace=@nextprintshare/server", "start"]
