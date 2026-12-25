# syntax=docker/dockerfile:1.7
# =============================================================================
#  The developer portal's image (Servers Anywhere brief B, step P1).
#
#  One composite build of Docusaurus, Storybook, TypeDoc, the Scalar API reference and the MongoDB
#  catalogue (scripts/portal/build-site.mjs: the same steps `pnpm portal:persistent` runs on the Mac),
#  served by unprivileged Nginx on port 8081 with a read-only file system and no secrets inside. The
#  only way in is a Cloudflare tunnel with Access over the whole host, then the portal's own sign-in: Nginx
#  asks the portal's program (answers.Dockerfile) about every request (docker/developer-portal/README.md).
#  Published to private GHCR by .github/workflows/publish-images.yml (target `portal`).
#
#    docker build -f docker/developer-portal/Dockerfile --target portal -t saha-textile-developer-portal .
#
#  From a full clone: the build reads the git history and release tags (the pages' freshness check,
#  Docusaurus's "last updated" lines, the database catalogue's changes since the last release). The
#  history stays in the build stage; the image holds the built site only.
#
#  PORTAL_SANDBOX_URL: where Scalar's Test Request reaches the API sandbox. Empty (no sandbox: 503) or
#  staging's `http(s)://<name>.staging.internal[:port]`; anything else, or a production host anywhere in
#  the API reference, fails the build (scripts/portal/sandbox-target.mjs).
# =============================================================================
ARG NODE_IMAGE=node:24.22.3-alpine
ARG NGINX_IMAGE=nginx:1.30.7-alpine

# ---- build: the whole portal, once ------------------------------------------
FROM ${NODE_IMAGE} AS build
RUN apk add --no-cache git && corepack enable && corepack prepare pnpm@12.15.0 --activate
# The pages' dates are the owner's own (India); a build at 01:00 there is still the day before in UTC.
ENV CI=1 PNPM_HOME=/pnpm PATH=/pnpm:$PATH TZ=Asia/Kolkata
WORKDIR /repo
COPY . .
# Storybook draws the shop's and the admin's own components with their own styles, so both apps install too.
RUN --mount=type=cache,id=saha-textile-pnpm,target=/pnpm/store \
	pnpm config set store-dir /pnpm/store && \
	pnpm install --frozen-lockfile \
		--filter "@saha-textile/developer-portal..." \
		--filter "@saha-textile/developer-portal-storybook..." \
		--filter "@saha-textile/developer-portal-typedoc..." \
		--filter "@saha-textile/developer-portal-scalar..." \
		--filter "@saha-textile/api..." \
		--filter "@saha-textile/adapters-db-mongo..." \
		--filter "@saha-textile/storefront..." \
		--filter "@saha-textile/admin..."
# The children read the workspace packages from their builds (dist), which a fresh checkout has not got yet.
RUN pnpm turbo run build \
	--filter "@saha-textile/api^..." \
	--filter "@saha-textile/storefront^..." \
	--filter "@saha-textile/admin^..." \
	--filter "@saha-textile/developer-portal-storybook^..."
# The short source-tree hash, as the other images are stamped (publish-images.yml); "dev" when not given.
ARG BUILD_ID=dev
# PORTAL_SKIP_VALIDATION=1 leaves out the pages' source validation, for a local look at a working copy whose pages
# are not yet marked fresh. A release never sets it: a stale page stops the portal's image as it stops the Mac's.
ARG PORTAL_SKIP_VALIDATION=
RUN node scripts/portal/build-site.mjs --out /out/portal --build-id "$BUILD_ID" \
	${PORTAL_SKIP_VALIDATION:+--skip-validation}
ARG PORTAL_SANDBOX_URL=
RUN node scripts/portal/sandbox-target.mjs --target "$PORTAL_SANDBOX_URL" --site /out/portal/site \
	--write /out/portal/sandbox-target

# ---- portal: static files behind unprivileged Nginx --------------------------
FROM ${NGINX_IMAGE} AS portal
# Only the portal's own start step runs: the stock ones edit /etc/nginx, which is read-only here.
RUN rm -f /docker-entrypoint.d/* /etc/nginx/conf.d/default.conf && \
	install -d -o nginx -g nginx -m 0755 /srv/guides /etc/portal/tls
COPY docker/developer-portal/nginx/nginx.conf /etc/nginx/nginx.conf
COPY docker/developer-portal/nginx/portal.conf docker/developer-portal/nginx/headers.conf \
	docker/developer-portal/nginx/program-proxy.conf docker/developer-portal/nginx/sign-in-headers.conf \
	docker/developer-portal/nginx/sandbox-proxy.conf docker/developer-portal/nginx/sandbox-off.conf \
	/etc/nginx/portal/
COPY --chmod=0755 docker/developer-portal/40-portal-sandbox.sh /docker-entrypoint.d/40-portal-sandbox.sh
COPY --from=build /out/portal/sandbox-target /etc/nginx/portal/sandbox-target
COPY --from=build /out/portal/site /usr/share/nginx/html
USER nginx
EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD wget -qO- http://127.0.0.1:8081/__portal/health >/dev/null || exit 1
