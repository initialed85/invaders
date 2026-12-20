# invaders

A browser Space Invaders-style game, served at <https://invaders.dev.initialed85.cc>.

Static frontend, no backend and no secrets: built into a container image and
published to `docker.io/initialed85/invaders`, deployed to the `home-dev`
cluster by Argo from `initialed85/home-ops`
(`clusters/dev/applications/invaders/`).

Prior art for the whole chain, follow it rather than inventing a new shape:

- `initialed85/slop-hello` — the smallest app that made it to a live dev host.
- `home-ops/SERVICES.md` — CI (Woodpecker), image publishing, ingress conventions.
- `home-ops/investigations/woodpecker-manual-repo-registration.md` — how to get
  a new repo running in Woodpecker when auto-discovery doesn't pick it up.
