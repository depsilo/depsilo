FROM golang:1.27.5-alpine3.24@sha256:b06f2e2c1335c73a9a528db388690cf5190e2d93d1352bfe962ddd2cfc21b968

ARG DEPSILO_URL

ENV GOPROXY=${DEPSILO_URL}/go

# The go command verifies module checksums against the checksum database:
# through Depsilo when a Go upstream mirrors it, directly otherwise. Fail if
# anything in the image turns that verification off.
RUN if [ "$(go env GOSUMDB)" = off ] || [ "$(go env GONOSUMDB)$(go env GOPRIVATE)$(go env GOINSECURE)" != "" ] || \
       go env GOFLAGS | grep -q -e -insecure; then \
        echo "go: checksum database verification is disabled" >&2; exit 1; \
    fi

WORKDIR /test
RUN go mod init testmod && go get golang.org/x/text@v0.14.0

RUN go list -m golang.org/x/text && echo "go: x/text OK"

# A verified lookup leaves the signed tree head it was checked against.
RUN database="$(go env GOSUMDB)" && \
    test -s "$(go env GOPATH)/pkg/sumdb/${database%% *}/latest" && \
    grep -q '^golang.org/x/text v0.14.0 h1:' go.sum && \
    go mod verify && echo "go: checksum database verification OK"
