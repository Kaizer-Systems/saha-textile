# syntax=docker/dockerfile:1.7
# =============================================================================
#  Release Console server agent (Servers Anywhere brief D1): one small process
#  per server that reads the machine (/proc, the disk) and its containers
#  (a fixed list of read-only Docker calls) and sends signed figures out to
#  the console. It opens no port and takes no command.
#
#    docker build -f docker/release-console-agent/Dockerfile -t saha-textile-release-console-agent .
#
#  Nothing secret is baked in: the key and the Access token arrive at run time
#  as a read-only file (/run/secrets/agent.env). See compose.yaml beside this.
# =============================================================================
ARG NODE_IMAGE=node:24.22.3-alpine

FROM ${NODE_IMAGE} AS base
RUN corepack enable && corepack prepare pnpm@12.15.0 --activate
ENV CI=1 PNPM_HOME=/pnpm PATH=/pnpm:$PATH
WORKDIR /repo

# ---- build: the agent and the contracts it checks its frames with -----------
FROM base AS build
COPY . .
RUN --mount=type=cache,id=saha-textile-pnpm,target=/pnpm/store \
	pnpm config set store-dir /pnpm/store && \
	pnpm install --frozen-lockfile --filter "@saha-textile/release-console-agent..."
RUN pnpm turbo run build --filter @saha-textile/release-console-agent
RUN --mount=type=cache,id=saha-textile-pnpm,target=/pnpm/store \
	pnpm --filter @saha-textile/release-console-agent deploy --legacy --prod /out/agent

# ---- run ---------------------------------------------------------------------
FROM ${NODE_IMAGE} AS agent
ENV NODE_ENV=production \
	HOST_PROC=/host/proc \
	DISK_PATH=/host/disk \
	DOCKER_SOCKET=/var/run/docker.sock \
	BACKLOG_DIR=/var/lib/release-console-agent
WORKDIR /app
COPY --from=build --chown=node:node /out/agent /app
# The durable backlog's folder, owned by the agent: a new named volume mounted here starts with this owner.
RUN install -d -o node -g node -m 0700 /var/lib/release-console-agent
USER node
# Its settings and key come from the secrets file, never from the image or `docker inspect`.
CMD ["node", "--env-file=/run/secrets/agent.env", "dist/main.js"]
