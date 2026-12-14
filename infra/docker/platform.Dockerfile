FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /opt/workthink
COPY package.json package-lock.json ./
COPY apps/platform/package.json ./apps/platform/
RUN --mount=type=cache,target=/root/.npm npm ci --workspace=@workthink/platform --omit=dev --ignore-scripts --no-audit --no-fund
COPY apps/platform/src ./apps/platform/src
COPY apps/platform/web ./apps/platform/web
COPY mcp/gateway/ ./mcp/gateway/
COPY mcp/database/ ./mcp/database/
COPY skills/ ./skills/
COPY dsh/branding ./dsh/branding
USER node
EXPOSE 3090
CMD ["node","apps/platform/src/server.mjs"]
