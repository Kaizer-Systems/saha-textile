# syntax=docker/dockerfile:1.7
# =============================================================================
#  The developer portal's own program (apps/portal-service), beside the portal on the tools server: its sign-in,
#  which Nginx asks about every request, and the live CA questionnaire at /live/. Two SQLite files in /data hold the
#  logins with their sessions, and every answer with its history and the comments; it runs as one copy on purpose
#  (apps/portal-service/src/store.ts).
#
#    docker build -f docker/developer-portal/service.Dockerfile --target portal-service \
#      -t saha-textile-portal-service .
#
#  The questions file is written at build time from the round pages of this commit
#  (scripts/ca-questionnaire/live-questions.mjs), so the image and the portal built from the same commit agree on
#  every question. Nothing secret is baked in: Cloudflare Access (PORTAL_ACCESS_TEAM, PORTAL_ACCESS_AUD) and the
#  logins (PORTAL_LOGINS) come from the environment at run time, and this-computer sign-in
#  (PORTAL_ANSWERS_ALLOW_LOCAL) is never set here. It runs as the node image's own user (uid 1000) with a read-only
#  root file system: only /data is written, a bind mount the host creates owned by 1000:1000.
#
#  Its own ignore file (service.Dockerfile.dockerignore) sends only what the build reads: the root .dockerignore
#  leaves docs/ out, and the questions come from two pages there.
# =============================================================================
ARG NODE_IMAGE=node:24.22.3-alpine

# ---- build: the program, its questions file, and its production install ------
FROM ${NODE_IMAGE} AS build
RUN corepack enable && corepack prepare pnpm@12.15.0 --activate
ENV CI=1 PNPM_HOME=/pnpm PATH=/pnpm:$PATH
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=saha-textile-pnpm,target=/pnpm/store \
	pnpm config set store-dir /pnpm/store && \
	pnpm install --frozen-lockfile --filter "@saha-textile/portal-service..."
RUN pnpm --filter @saha-textile/portal-service build
RUN mkdir -p /app && node scripts/ca-questionnaire/live-questions.mjs /app/questions.json
RUN --mount=type=cache,id=saha-textile-pnpm,target=/pnpm/store \
	pnpm --filter @saha-textile/portal-service deploy --legacy --prod /out/portal-service
# The Word form builder and the reader it uses, without their tests: dist/word-export.js loads
# ../../../scripts/ca-questionnaire/word.mjs, so the same layout is kept under /app.
RUN mkdir -p /out/ca-questionnaire && \
	cp scripts/ca-questionnaire/*.mjs scripts/ca-questionnaire/live-links.json /out/ca-questionnaire/ && \
	rm -f /out/ca-questionnaire/*.test.mjs

# ---- run ---------------------------------------------------------------------
FROM ${NODE_IMAGE} AS portal-service
ENV NODE_ENV=production \
	PORTAL_ANSWERS_HOST=0.0.0.0 \
	PORTAL_ANSWERS_PORT=8090 \
	PORTAL_ANSWERS_DATA_DIR=/data \
	PORTAL_ANSWERS_QUESTIONS=/app/questions.json
# The code stays root's and read-only to the program. /data exists in the image for a plain `docker run`; on the
# server it is the host's bind mount, which the host owns as 1000:1000 (nothing here changes it at run time).
COPY --from=build /out/portal-service /app/apps/portal-service
COPY --from=build /out/ca-questionnaire /app/scripts/ca-questionnaire
# The questions' pictures for the Word form, where scripts/ca-questionnaire/pictures.mjs looks for them.
COPY --from=build /repo/apps/developer-portal/static/img/ca-questions /app/apps/developer-portal/static/img/ca-questions
COPY --from=build /app/questions.json /app/questions.json
RUN install -d -o node -g node -m 0700 /data
WORKDIR /app/apps/portal-service
USER node
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD wget -qO- http://127.0.0.1:8090/live/health >/dev/null || exit 1
CMD ["node", "dist/main.js"]
