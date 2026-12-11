# Sync server image (docs/PLAN.md §15). Build from the repository root:
#   docker build -f infra/server.Dockerfile -t trazo-server .
FROM node:22-alpine AS build
WORKDIR /app
COPY . .
# Only the server and the workspaces it uses; the web app's tooling is not needed here.
RUN npm ci --no-audit --no-fund --workspace @trazo/server \
 && npm run build --workspace @trazo/server

# The build is a single self-contained bundle: no node_modules in the runtime image.
FROM node:22-alpine
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
WORKDIR /app
COPY --from=build /app/apps/server/dist ./dist
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1
CMD ["node", "--enable-source-maps", "dist/main.js"]
