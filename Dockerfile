# syntax=docker/dockerfile:1
# INVADERS: the game, served by nginx.
#   docker build -t invaders .
#   docker run --rm -p 8080:8080 invaders
#   curl -fsS localhost:8080/healthz
#
# Deliberately no build step: web/ is copied straight into the image, so there is nothing to
# compile and nothing to audit beyond the three static files themselves.
#
# Base is nginxinc/nginx-unprivileged (the estate's shape for static hosts): it starts as the
# non-root nginx user (UID 101) and listens on 8080, so no privileged port and no setuid dance.
# See nginx.conf for the /healthz contract the k8s probes need.

FROM docker.io/nginxinc/nginx-unprivileged:1.27-alpine

LABEL org.opencontainers.image.title="invaders" \
      org.opencontainers.image.description="Space Invaders-style browser game - zero dependencies, canvas + WebAudio only" \
      org.opencontainers.image.source="https://github.com/initialed85/invaders" \
      org.opencontainers.image.licenses="MIT"

# Replace the image's default site with ours (listen 8080 + /healthz).
COPY nginx.conf /etc/nginx/conf.d/default.conf

# The game itself: index.html + style.css + game.js, no dependencies, no external assets.
COPY web/ /usr/share/nginx/html/

EXPOSE 8080

# The base image already runs as nginx (UID 101); say so explicitly so the guarantee is
# visible in the image metadata rather than implied.
USER 101

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1