FROM alpine:3.23.8@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2

ARG DEPSILO_URL

# Replace both repositories instead of adding a supplemental -X source. This
# proves the index and package downloads all pass through Depsilo.
RUN release="v$(cut -d. -f1,2 /etc/alpine-release)" \
    && printf '%s\n' \
      "${DEPSILO_URL}/alpine/${release}/main" \
      "${DEPSILO_URL}/alpine/${release}/community" \
      > /etc/apk/repositories \
    && apk add --no-cache curl

RUN curl --version | head -1 && echo "alpine: curl OK"
