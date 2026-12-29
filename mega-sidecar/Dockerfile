FROM node:20-slim

RUN apt-get update && apt-get install -y wget && rm -rf /var/lib/apt/lists/*

# shortcut: unverified upstream .deb, tolerated on the private LAN segment;
# pin the URL to an explicit version + verify a sha256 when this faces the
# internet, and consider a non-root USER with /root/.megaCmd moved to its HOME.
RUN wget -O /tmp/megacmd.deb https://mega.nz/linux/repo/Debian_12/amd64/megacmd-Debian_12_amd64.deb && \
    apt-get update && apt-get install -y /tmp/megacmd.deb && \
    rm -f /tmp/megacmd.deb && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json server.js ./

RUN npm ci --omit=dev

EXPOSE 3002

CMD ["node", "server.js"]
