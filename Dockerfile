# Image de production : build de l'interface puis exécution du serveur Node.
FROM node:22-bookworm-slim AS client
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci
COPY client/ ./
# vite build seul : la vérification des types (npm run build) a besoin des sources du serveur, absentes de cette étape
RUN npx vite build

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client && rm -rf /var/lib/apt/lists/*
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev && npm install --no-save tsx
COPY server/ ./
COPY --from=client /app/client/dist /app/client/dist
COPY scripts /app/scripts
ENV NODE_ENV=production PORT=3000 UPLOAD_DIR=/data/uploads TZ=Africa/Casablanca
RUN useradd -r -u 10001 app && mkdir -p /data/uploads && chown -R app /data
USER app
EXPOSE 3000
CMD ["npx", "tsx", "src/index.ts"]
