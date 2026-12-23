# One stand-in server of the split-server run (droplet brief R3-F a; scripts/split-server/run.mjs): a Docker host of
# its own inside a privileged container, on the run's stand-in private network, so the layout's compose files publish
# the link's ports on its private address unchanged. The tools a server's release scripts use (bin/deploy-wave.sh,
# bin/lib.sh, bin/scaler-host.sh) are added. Test support only: never published, never deployed.
FROM docker:28.5.1-dind
# python3: the host helper (bin/scaler-host.sh) writes the watcher's self.json with it, as on an Ubuntu droplet.
RUN apk add --no-cache bash coreutils curl findutils gzip jq openssl python3 tar util-linux
