# Debian serves its archive and its security updates as two repositories on
# deb.debian.org, debian and debian-security; the built-in official Debian
# Upstream carries both, and a client reaches them as /apt/<repository>.
FROM debian:bookworm@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75 AS debian

ARG DEPSILO_URL

RUN if [ -n "$DEPSILO_URL" ]; then \
      sed -i "s|http://deb.debian.org|${DEPSILO_URL}/apt|g" /etc/apt/sources.list.d/debian.sources && \
      grep -Fq "${DEPSILO_URL}/apt/debian-security" /etc/apt/sources.list.d/debian.sources && \
      ! grep -Fq "deb.debian.org" /etc/apt/sources.list.d/debian.sources; \
    fi

RUN apt-get update && apt-get install -y --no-install-recommends jq \
    && jq --version > /debian-jq-version \
    && rm -rf /var/lib/apt/lists/*

FROM ubuntu:22.04@sha256:0e0a0fc6d18feda9db1590da249ac93e8d5abfea8f4c3c0c849ce512b5ef8982

ARG DEPSILO_URL

# Replace default sources with the Depsilo APT route when configured.
RUN if [ -n "$DEPSILO_URL" ]; then \
      sed -i "s|http://archive.ubuntu.com|${DEPSILO_URL}/apt|g" /etc/apt/sources.list && \
      sed -i "s|http://security.ubuntu.com|${DEPSILO_URL}/apt|g" /etc/apt/sources.list; \
    fi

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    wget \
    jq \
    && rm -rf /var/lib/apt/lists/*

# Verify installation
RUN curl --version | head -1 && echo "curl OK"
RUN wget --version | head -1 && echo "wget OK"
RUN jq --version && echo "jq OK"

# A build runs only the stages its final stage needs: this copy makes the
# Debian stage part of every run.
COPY --from=debian /debian-jq-version /debian-jq-version
RUN cat /debian-jq-version && echo "debian jq OK"
