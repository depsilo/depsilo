# Docker Registry E2E is opt-in and is not part of `make test-e2e`.
#
# Verifying `docker pull` through Depsilo requires docker-in-docker (--privileged
# + /var/run/docker.sock or a nested dockerd). That's expensive in CI and
# environment-specific, so this target is opt-in.
#
# Run with:    make test-docker-docker
#
# What it does: spins up a privileged dind container, points it at Depsilo's
# /v2/ endpoint as a registry mirror, and runs `docker pull` of a tiny image
# through the mirror, or with the argument "direct" of one that names Depsilo's
# host. Success means Depsilo's docker adapter (token negotiation +
# manifest+blob fetch) is wired correctly end-to-end.

FROM docker:29-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c

ARG DEPSILO_URL

# daemon.json points dockerd inside this container at Depsilo as a registry
# mirror. The insecure-registries entry is for the pull that names the host:
# Docker refuses that one over plain HTTP, but not a mirror.
RUN registry_host="${DEPSILO_URL#*://}" \
    && printf '%s' "${registry_host}" > /registry-host \
    && mkdir -p /etc/docker \
    && printf '{\n  "registry-mirrors": ["%s"],\n  "insecure-registries": ["%s"]\n}\n' "${DEPSILO_URL}" "${registry_host}" > /etc/docker/daemon.json

# A fresh daemon pulls by an unqualified Docker Hub name. The Make target
# checks Depsilo counters so daemon fallback to Docker Hub cannot pass unseen;
# the daemon's mirror and endpoint log lines show which endpoint served it.
# Docker 29 also asks for tags that most images lack, the reason for the pull
# by host name: Docker Hub cannot stand in for a wrong answer to it. It is a run
# of its own, because its requests would hide a mirror that is not used.
RUN printf '#!/bin/sh\nset -e\nexport DOCKER_HOST=unix:///var/run/docker.sock\nimage="alpine:3.18"\n[ "${1:-}" != direct ] || image="$(cat /registry-host)/library/busybox:1.36"\ndockerd >/var/log/dockerd.log 2>&1 &\nfor i in $(seq 1 30); do\n  docker info >/dev/null 2>&1 && break\n  sleep 1\ndone\ndocker info >/dev/null || (echo "dockerd failed to start"; tail /var/log/dockerd.log; exit 1)\ndocker pull "$image"\ndocker image inspect "$image" >/dev/null\ngrep -i -E "mirror|endpoint|fallback|error" /var/log/dockerd.log | tail -n 20 || true\necho "docker: pull of $image completed"\n' > /smoke.sh && chmod +x /smoke.sh

CMD ["/smoke.sh"]
