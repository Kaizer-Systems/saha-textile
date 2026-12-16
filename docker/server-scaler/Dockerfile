# syntax=docker/dockerfile:1.7
# =============================================================================
#  The server's scaler (droplet brief SC7, R2-A; scaler design §1): the
#  decider half, one per server that runs a part that scales. It checks each
#  copy over the private network, reads the edge's per-request lines (UDP
#  syslog), /proc and the cgroup tree read only, and writes requests and its
#  state for the host helper and the agent. It has no Docker access and takes
#  no command.
#
#    docker build -f docker/server-scaler/Dockerfile --target scaler -t saha-textile-server-scaler .
#
#  Nothing secret is baked in: the ops token arrives at run time as a
#  read-only file (/run/secrets/scaler.env; docker/production/parts/scaler.yaml).
# =============================================================================
ARG NODE_IMAGE=node:24.22.3-alpine

FROM ${NODE_IMAGE} AS base
RUN corepack enable && corepack prepare pnpm@12.15.0 --activate
ENV CI=1 PNPM_HOME=/pnpm PATH=/pnpm:$PATH
WORKDIR /repo

# ---- build: the scaler and the contracts it checks its files with ------------
FROM base AS build
COPY . .
RUN --mount=type=cache,id=saha-textile-pnpm,target=/pnpm/store \
	pnpm config set store-dir /pnpm/store && \
	pnpm install --frozen-lockfile --filter "@saha-textile/server-scaler..."
RUN pnpm turbo run build --filter @saha-textile/server-scaler
RUN --mount=type=cache,id=saha-textile-pnpm,target=/pnpm/store \
	pnpm --filter @saha-textile/server-scaler deploy --legacy --prod /out/scaler

# ---- run ---------------------------------------------------------------------
FROM ${NODE_IMAGE} AS scaler
ENV NODE_ENV=production \
	HOST_PROC=/host/proc \
	HOST_CGROUP=/host/sys/fs/cgroup \
	SCALER_DIR=/scaler \
	STATUS_DIR=/host/status
WORKDIR /app
COPY --from=build --chown=node:node /out/scaler /app
# The node image's own user (uid 1000): scaler/requests and scaler/out on the host are that user's.
USER node
EXPOSE 5514/udp
# Its one setting comes from the secrets file, never from the image or `docker inspect`. A small heap: it holds 15
# minutes of figures in 10-second slots and runs in 64 MB.
CMD ["node", "--max-old-space-size=32", "--env-file-if-exists=/run/secrets/scaler.env", "dist/main.js"]
