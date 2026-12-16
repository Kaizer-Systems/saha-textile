#!/usr/bin/env bash
# The deploy job's image lookup (.github/workflows/deploy.yml): this commit's four images in GHCR,
# found by the code fingerprint (the tree tag publish-images.yml pushes), pinned by digest. Writes
# `found=true|false` and `<target>=ghcr.io/<owner>/saha-textile-<target>@sha256:…` to
# $GITHUB_OUTPUT and prints nothing else. Needs a GHCR sign-in that can read the packages.
#
# The Release Console's server agent (saha-textile-release-console-agent) and the server's scaler
# (saha-textile-server-scaler) are looked up the same way and written as `agent=…` and `scaler=…` when they are
# there. Neither decides `found`: a deploy runs without them (the release then carries no agent, no scaler), so a
# commit published before they had an image still deploys.
set -euo pipefail

owner="$(printf '%s' "${GITHUB_REPOSITORY_OWNER:?GITHUB_REPOSITORY_OWNER is not set}" | tr '[:upper:]' '[:lower:]')"
tree="$(git rev-parse 'HEAD^{tree}')"
out="${GITHUB_OUTPUT:-/dev/stdout}"

# The digest of one image's tree tag, or nothing when it is not in GHCR.
digest_of() {
	local digest
	digest="$(docker buildx imagetools inspect "$1:tree-$tree" --format '{{ .Manifest.Digest }}' 2>/dev/null || true)"
	if [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then printf '%s' "$digest"; fi
}

found=true
for target in api storefront admin ops; do
	ref="ghcr.io/$owner/saha-textile-$target"
	digest="$(digest_of "$ref")"
	if [[ -n "$digest" ]]; then
		printf '%s=%s@%s\n' "$target" "$ref" "$digest" >>"$out"
	else
		found=false
	fi
done
ref="ghcr.io/$owner/saha-textile-release-console-agent"
digest="$(digest_of "$ref")"
if [[ -n "$digest" ]]; then printf 'agent=%s@%s\n' "$ref" "$digest" >>"$out"; fi
ref="ghcr.io/$owner/saha-textile-server-scaler"
digest="$(digest_of "$ref")"
if [[ -n "$digest" ]]; then printf 'scaler=%s@%s\n' "$ref" "$digest" >>"$out"; fi
printf 'found=%s\n' "$found" >>"$out"
