FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY backend ./backend
COPY frontend ./frontend

RUN npm ci --workspaces --include-workspace-root
RUN npm run db:generate --workspace @vaishnora/backend
RUN npm run build --workspace @vaishnora/backend \
    && npm run build --workspace @vaishnora/frontend
RUN mkdir -p backend/public \
    && cp -R frontend/dist/. backend/public/

FROM build AS migrate
CMD ["npm", "run", "db:migrate:deploy", "--workspace", "@vaishnora/backend"]

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json
RUN npm ci --omit=dev --workspace @vaishnora/backend --include-workspace-root \
    && npm cache clean --force

COPY --from=build /app/backend/dist ./backend/dist
COPY --from=build /app/backend/public ./backend/public

USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/api/v1/health/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "backend/dist/index.js"]
