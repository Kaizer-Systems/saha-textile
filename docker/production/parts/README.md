# Compose parts

Each server's compose file is put together from these pieces by `scripts/deploy/layout/compose.mjs`, for the parts
its layout gives it (`docker/production/layouts/README.md`). They are today's `docker/production/compose.yaml` cut
into pieces word for word: with one server they put back exactly that file, and a test compares the two. Until that
file goes (end-of-project clean-up list), a change to the stack is made in both, and the test says when they differ.

| File           | Holds                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| `base.yaml`    | The header, the shared `x-hardened` settings and the private network                                          |
| `app.yaml`     | What the API and the worker share: `x-app` and their `api.env`                                                |
| `mongo.yaml`   | MongoDB, its secret files and volumes                                                                         |
| `redis.yaml`   | Redis, its password and volume                                                                                |
| `search.yaml`  | Meilisearch (Compose service `meilisearch`), its settings and volume                                          |
| `api.yaml`     | The API (two copies unless the layout says otherwise)                                                         |
| `worker.yaml`  | The background worker                                                                                         |
| `shop.yaml`    | The storefront (Compose service `storefront`)                                                                 |
| `admin.yaml`   | The admin app                                                                                                 |
| `edge.yaml`    | Nginx in front of the public parts                                                                            |
| `scaler.yaml`  | The server's scaler, the decider: on a server that runs a part that scales, once the release names its image  |
| `ops.yaml`     | Backup and check tools, on every server (a profile, never a service)                                          |
| `link.yaml`    | Links between the environment's servers, TLS both ways (several servers)                                      |
| `portal.yaml`  | The developer portal and its tunnel (in step with `docker/developer-portal`)                                  |
| `console.yaml` | The Release Console in server mode and its tunnel (in step with `docker/release-console/server.compose.yaml`) |

A part file is a small compose file: `services:`, `secrets:` and `volumes:` sections whose entries are copied into the
server's file in a fixed order. Lines that start with `#:` describe the part file itself and are left out. With more
than one server the plan changes the copied pieces: a service that runs elsewhere leaves `depends_on`, data services
answer to their internal names, the tools container on a server with no edge mounts no certificate, a server with a
volume keeps its data there, and the link's two marker lines are filled.

`node scripts/deploy/plan-layout.mjs compose <environment> <server>` prints any server's file.
