.DEFAULT_GOAL := help

# ─── Variables ────────────────────────────────
APP        := depsilo
BIN_DIR    := bin
BIN        := $(BIN_DIR)/$(APP)
DIST_DIR   := dist
WEB_DIR    := web
WEB_DIST   ?= $(WEB_DIR)/dist
CONFIG     := config.toml
DEV_JWT_SECRET ?= .dev-jwt-secret
PID_FILE   := .server.pid
DEV_LOG    := .dev.log
PORT       ?= 23333
DEV_URL    ?= http://localhost:$(PORT)
UI_HOST    ?= 127.0.0.1
UI_PORT    ?= 5173
TEST_DIR   := testground
NPM_RUN    := npm --prefix $(WEB_DIR) run
VITE_BIN   ?= $(WEB_DIR)/node_modules/.bin/vite
GO_PROD_PKGS := ./cmd/... ./internal/... ./web
GO_TEST_PKGS := $(GO_PROD_PKGS) ./tests/unit/... ./tests/mock/...
# Race detection is intentionally concentrated on packages that own goroutines,
# shared mutable state, streaming lifecycles, or background schedulers. The full
# non-race suite still covers every production and cross-module package.
GO_RACE_PKGS := \
	./internal/accesslog/... \
	./internal/adapter \
	./internal/adapter/huggingface/... \
	./internal/api/... \
	./internal/asyncruntime/... \
	./internal/audit/... \
	./internal/blocklist/... \
	./internal/cache/... \
	./internal/compilecache/... \
	./internal/config/... \
	./internal/db/... \
	./internal/distribution/... \
	./internal/identity/... \
	./internal/middleware/... \
	./internal/notify/... \
	./internal/quarantine/... \
	./internal/rules/... \
	./internal/security/... \
	./internal/server/... \
	./internal/traffic/... \
	./internal/upstream/... \
	./internal/upstreamupdates/...

# ─── Version injection ────────────────────────
# Match only semver-style tags (v0.2.3) to avoid descriptive tags like
# "portal-redesign-complete" polluting the version pill. Strip leading "v"
# so backend serves clean "0.2.3" — frontend formatVersion() re-prepends
# "v", avoiding "vv0.2.3" double-v.
VERSION    ?= $(shell value=$$(git describe --tags --match 'v[0-9]*.[0-9]*.[0-9]*' --always --dirty 2>/dev/null || true); printf '%s\n' "$${value:-dev}" | sed 's/^v//')
COMMIT     ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo unknown)
BUILD_DATE ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
LDFLAGS    := -X depsilo/internal/version.Version=$(VERSION) \
              -X depsilo/internal/version.Commit=$(COMMIT) \
              -X depsilo/internal/version.BuildDate=$(BUILD_DATE)
GO_BUILD   := CGO_ENABLED=0 go build -trimpath -buildvcs=false -ldflags "$(LDFLAGS)"
# Development tools (linters, generators) are pinned in their own module so they
# never enter the product's dependency graph, SBOM, or vulnerability scan.
GO_DEV_TOOL := go tool -modfile=tools/go.mod
API_CONTRACT_TS := web/src/lib/generated/apiContract.ts

# ─── Setup and build ──────────────────────────
.PHONY: setup setup-ui version prepare-go frontend build build-dev-server tray app-macos install-linux uninstall-linux autostart-linux unautostart-linux

setup:                          ## Install the Go and frontend development dependencies
	go mod download
	npm --prefix $(WEB_DIR) ci

setup-ui: setup                 ## Install the dependencies and Playwright Chromium
	cd $(WEB_DIR) && npx --no-install playwright install chromium

version:                        ## Print the build metadata injected into binaries
	@printf 'version=%s\ncommit=%s\nbuild_date=%s\n' "$(VERSION)" "$(COMMIT)" "$(BUILD_DATE)"

# Go embeds web/dist. Keep backend-only checks usable on a fresh clone without
# forcing a complete frontend build; `frontend` replaces this tiny placeholder.
prepare-go:                     # internal: create the Go embed directory if missing
	@bash scripts/prepare-go-embed.sh "$(WEB_DIST)"

frontend:                       # internal: build the frontend
	$(NPM_RUN) build

$(BIN_DIR):
	mkdir -p $@

build: frontend | $(BIN_DIR)    ## Build the frontend and the depsilo binary
	$(GO_BUILD) -o $(BIN) ./cmd/depsilo

build-dev-server: prepare-go | $(BIN_DIR)  # internal: build only the backend, for Vite hot reload
	$(GO_BUILD) -o $(BIN) ./cmd/depsilo

tray: frontend | $(BIN_DIR)     ## Build the desktop tray app
	go build -trimpath -buildvcs=false -ldflags "$(LDFLAGS)" -o $(BIN_DIR)/$(APP)-tray ./cmd/depsilo-tray

app-macos: tray                 ## Package the macOS .app bundle (run on macOS)
	@bash scripts/build-macos-app.sh "$(VERSION)"

LINUX_ACTION_install-linux    := install
LINUX_ACTION_uninstall-linux  := uninstall
LINUX_ACTION_autostart-linux  := autostart-enable
LINUX_ACTION_unautostart-linux := autostart-disable

install-linux: tray             ## Linux: install the desktop app
uninstall-linux:                # compat: uninstall the Linux desktop app
autostart-linux:                ## Linux: start the desktop app at login
unautostart-linux:              # compat: stop starting the desktop app at login
install-linux uninstall-linux autostart-linux unautostart-linux:
	@bash scripts/install-linux.sh $(LINUX_ACTION_$@)

# ─── Run ──────────────────────────────────────
.PHONY: run dev dev-ui stop logs

run: build                      ## Build and run in the foreground (reuses the local dev JWT)
	@DEPSILO_DEV_JWT_FILE="$(DEV_JWT_SECRET)" bash scripts/run-dev.sh "./$(BIN)" "$(CONFIG)"

dev: build stop                 ## Build and run in the background (dev mode)
	@DEPSILO_DEV_JWT_FILE="$(DEV_JWT_SECRET)" bash scripts/dev-service.sh start \
		"./$(BIN)" "$(CONFIG)" "$(PID_FILE)" "$(DEV_LOG)" "$(DEV_URL)" --port "$(PORT)"

dev-ui: build-dev-server        ## Run the backend with Vite hot reload (Ctrl-C stops both)
	@bash scripts/dev-service.sh stop "./$(BIN)" "$(PID_FILE)"
	@DEPSILO_DEV_JWT_FILE="$(DEV_JWT_SECRET)" bash scripts/dev-service.sh start \
		"./$(BIN)" "$(CONFIG)" "$(PID_FILE)" "$(DEV_LOG)" "$(DEV_URL)" --port "$(PORT)"
	@bash scripts/dev-ui.sh scripts/dev-service.sh \
		"./$(BIN)" "$(PID_FILE)" "$(DEV_URL)" -- \
		"$(VITE_BIN)" "$(WEB_DIR)" --config "$(WEB_DIR)/vite.config.ts" \
		--host "$(UI_HOST)" --port "$(UI_PORT)" --strictPort

stop:                           ## Stop the background dev service
	@bash scripts/dev-service.sh stop "./$(BIN)" "$(PID_FILE)"

logs:                           ## Follow the dev service log
	@bash scripts/dev-service.sh logs "$(DEV_LOG)"

# ─── CLI shortcuts ────────────────────────────
.PHONY: cli-status cli-activate cli-warmup cli-flush cli-stop

CLI_ARGS_cli-status   := status
CLI_ARGS_cli-activate := activate
CLI_ARGS_cli-warmup   := warmup $(ECO) $(PKGS)
CLI_ARGS_cli-flush    := flush
CLI_ARGS_cli-stop     := stop

cli-status cli-activate cli-warmup cli-flush cli-stop:
	@./$(BIN) $(CLI_ARGS_$@)

# ─── SBOM ─────────────────────────────────────
.PHONY: sbom

# Local SBOM generation mirrors what CI emits on a tag push. Useful for
# spot-checking what ships with a release, or for buyers asking "what's
# in the binary?" without waiting for the next release. Requires syft
# (https://github.com/anchore/syft) — installs are one-line.
sbom:                           # maintainer: generate SBOMs (CycloneDX and SPDX)
	@command -v syft >/dev/null 2>&1 || { echo "syft not installed. Install: curl -sSfL https://raw.githubusercontent.com/anchore/syft/main/install.sh | sh -s -- -b /usr/local/bin"; exit 1; }
	@mkdir -p dist/sbom
	@VERSION="$(VERSION)"; \
		syft dir:. -o cyclonedx-json="dist/sbom/depsilo-$$VERSION-source.cdx.json" \
		           -o spdx-json="dist/sbom/depsilo-$$VERSION-source.spdx.json" \
		           --quiet; \
		echo "wrote dist/sbom/depsilo-$$VERSION-source.cdx.json"; \
		echo "wrote dist/sbom/depsilo-$$VERSION-source.spdx.json"

# ─── Tests ────────────────────────────────────
.PHONY: test test-full test-race test-integration test-ui test-ui-production test-compiler-cache test-compiler-cache-qualified test-s3

test: prepare-go                ## Fast Go tests (cached, skips slow stress cases)
	go test -short $(GO_TEST_PKGS)

test-full: prepare-go           ## Full Go tests (every package, no race detector, uncached)
	go test -count=1 $(GO_TEST_PKGS)

test-race: prepare-go           ## Race detector on the concurrency and lifecycle packages
	go test -race -count=1 $(GO_RACE_PKGS)

test-integration: prepare-go    ## Integration tests (local service and mock upstream)
	go test ./tests/integration/... -count=1 -timeout 300s -tags integration

test-ui:                        ## Browser smoke tests (needs Playwright Chromium: make setup-ui)
	$(NPM_RUN) test:ui:smoke

test-ui-production: build       ## Browser smoke test of the frontend embedded in the binary
	$(NPM_RUN) test:ui:production

test-compiler-cache:              ## Check a running compiler cache with ccache and sccache
	@bash scripts/test-compiler-cache.sh

test-compiler-cache-qualified: build-dev-server  # release: bootstrap a service and credential, then run ccache and sccache
	@bash scripts/test-compiler-cache-qualified.sh

test-s3:                         ## Check the S3 storage contract against pinned RustFS
	@bash scripts/test-s3.sh

# ─── Docker E2E ──────────────────────────────
# Every fixture accepts one DEPSILO_URL build arg and derives its own route.
# Docker Registry remains opt-in because it additionally requires dind.
DOCKER_HOST_ALIAS       ?= host.docker.internal
DEPSILO_URL             ?= http://$(DOCKER_HOST_ALIAS):$(PORT)
DOCKER_E2E_BUILD_FLAGS  := --no-cache --progress=plain --add-host=$(DOCKER_HOST_ALIAS):host-gateway
TEST_DOCKER_ALL_ECOS    := pypi apt npm go cargo maven rubygems composer nuget conda cran alpine helm huggingface
TEST_DOCKER_ALL_TARGETS := $(addprefix test-docker-,$(TEST_DOCKER_ALL_ECOS))
TEST_DOCKER_ECOS        := $(TEST_DOCKER_ALL_ECOS) docker
override E2E_STATE_DIR       := $(CURDIR)/.test-e2e-state
# E2E_ORIGIN_FIRST=1 tries each ecosystem's official registry before the
# example's regional mirrors (CI runners sit outside mainland China).
E2E_ORIGIN_FIRST             ?= 0
override E2E_CONFIG          := $(if $(filter 1,$(E2E_ORIGIN_FIRST)),$(E2E_STATE_DIR)/config.toml,config.example.toml)
override E2E_HOME            := $(E2E_STATE_DIR)/home
override E2E_DATA_DIR        := $(E2E_STATE_DIR)/data
override E2E_DATABASE        := $(E2E_DATA_DIR)/depsilo.db
override E2E_STORAGE         := $(E2E_DATA_DIR)/cache
override E2E_COMPILE_STORAGE := $(E2E_DATA_DIR)/compile-cache
override E2E_JWT_SECRET      := $(E2E_STATE_DIR)/.dev-jwt-secret
override E2E_PID_FILE        := $(E2E_STATE_DIR)/.server.pid
override E2E_LOG             := $(E2E_STATE_DIR)/.dev.log

.PHONY: test-e2e-server $(TEST_DOCKER_ALL_TARGETS) test-docker-docker test-e2e test-clean

test-e2e-server: build-dev-server  # internal: start only the backend the real-client tests need
	@set -eu; \
		bash scripts/e2e-state.sh guard "$(E2E_STATE_DIR)"; \
		bash scripts/dev-service.sh stop "./$(BIN)" "$(E2E_PID_FILE)"; \
		bash scripts/e2e-state.sh prepare "$(E2E_STATE_DIR)"; \
		if [ "$(E2E_ORIGIN_FIRST)" = 1 ]; then python3 -I scripts/e2e-origin-first.py config.example.toml "$(E2E_CONFIG)"; fi; \
		trap 'bash scripts/dev-service.sh stop "./$(BIN)" "$(E2E_PID_FILE)" >/dev/null 2>&1 || true; bash scripts/e2e-state.sh clean "$(E2E_STATE_DIR)"' EXIT INT TERM; \
		HOME="$(E2E_HOME)" DEPSILO_CONFIG="$(E2E_CONFIG)" \
			DEPSILO_DEV_JWT_FILE="$(E2E_JWT_SECRET)" \
			DEPSILO_DATABASE_DSN="$(E2E_DATABASE)" \
			DEPSILO_STORAGE_PATH="$(E2E_STORAGE)" \
			DEPSILO_COMPILE_CACHE_STORAGE_PATH="$(E2E_COMPILE_STORAGE)" \
			bash scripts/dev-service.sh start "./$(BIN)" "$(E2E_CONFIG)" \
			"$(E2E_PID_FILE)" "$(E2E_LOG)" "$(DEV_URL)" --port "$(PORT)"; \
		trap - EXIT INT TERM

$(TEST_DOCKER_ALL_TARGETS): test-docker-%: test-e2e-server
	@echo "=== [$*] real-client E2E ==="
	docker build $(DOCKER_E2E_BUILD_FLAGS) --build-arg DEPSILO_URL=$(DEPSILO_URL) \
		-t depsilo-test-$* $(TEST_DIR)/docker-$*

test-docker-docker: test-e2e-server  # opt-in: Docker Registry dind E2E
	@echo "=== [docker] two clean dind clients via Docker Hub mirror ==="
	docker build $(DOCKER_E2E_BUILD_FLAGS) --build-arg DEPSILO_URL=$(DEPSILO_URL) \
		-t depsilo-test-docker $(TEST_DIR)/docker-docker
	@# Request counters come from access-log rollups flushed in batches
	@# (access_log.batch_interval is 5s in config.example.toml), so each check
	@# waits for its counter instead of reading it once right after the pull.
	@set -eu; \
		command -v jq >/dev/null; \
		counter() { curl -fsS "$(DEV_URL)/api/v1/stats" | jq -r "$$1"; }; \
		await_above() { value=$$(counter "$$1"); for attempt in $$(seq 1 30); do [ "$$value" -gt "$$2" ] && break; sleep 1; value=$$(counter "$$1"); done; echo "$$value"; }; \
		explain() { echo "$$1" >&2; grep -E '/v2/|docker' "$(E2E_LOG)" | tail -n 40 >&2 || true; exit 1; }; \
		before=$$(counter '.today.total_requests'); \
		docker run --rm --privileged --add-host=$(DOCKER_HOST_ALIAS):host-gateway depsilo-test-docker; \
		first=$$(await_above '.today.total_requests' "$$before"); \
		test "$$first" -gt "$$before" || explain 'Docker Hub pull bypassed Depsilo'; \
		sleep 6; \
		first_hits=$$(counter '.today.hit_count'); \
		docker run --rm --privileged --add-host=$(DOCKER_HOST_ALIAS):host-gateway depsilo-test-docker; \
		second_hits=$$(await_above '.today.hit_count' "$$first_hits"); \
		test "$$second_hits" -gt "$$first_hits" || explain 'second clean Docker client did not hit Depsilo cache'; \
		echo "Docker proxy verified: requests $$before -> $$first, hits $$first_hits -> $$second_hits"

test-e2e: $(TEST_DOCKER_ALL_TARGETS)  ## Run the 14 real-client E2E tests
	@echo ">>> ALL 14 ECOSYSTEMS PASSED"

test-clean:                     ## Remove the real-client E2E state and images
	@bash scripts/e2e-state.sh guard "$(E2E_STATE_DIR)"
	@bash scripts/dev-service.sh stop "./$(BIN)" "$(E2E_PID_FILE)"
	@bash scripts/e2e-state.sh clean "$(E2E_STATE_DIR)"
	@docker rmi $(addprefix depsilo-test-,$(TEST_DOCKER_ECOS)) >/dev/null 2>&1 || true
	@echo ">>> test env removed"

# ─── Docker ───────────────────────────────────
DOCKER_IMAGE := depsilo/depsilo
DOCKER_TAG   := local
DOCKER_NAME  := depsilo-local
COMPOSE      ?= docker compose

.PHONY: docker-build docker-run docker-stop docker-logs docker-shell docker-status docker-compose-up docker-compose-down docker-test

docker-build:                   ## Build the Docker image locally
	docker build -t $(DOCKER_IMAGE):$(DOCKER_TAG) .
	@echo ">>> built $(DOCKER_IMAGE):$(DOCKER_TAG)"
	@docker images $(DOCKER_IMAGE):$(DOCKER_TAG) --format "    Size: {{.Size}}"

docker-run: docker-stop         ## Run the local container
	@mkdir -p data
	@test -f "$(CONFIG)" || { echo "missing $(CONFIG); create it before docker-run" >&2; exit 1; }
	@secret="$${DEPSILO_AUTH_JWT_SECRET:-}"; \
		if [ -z "$$secret" ] && [ -s "$(DEV_JWT_SECRET)" ]; then secret=$$(cat "$(DEV_JWT_SECRET)"); fi; \
		if [ -z "$$secret" ]; then echo "set DEPSILO_AUTH_JWT_SECRET or run make run once" >&2; exit 1; fi; \
		DEPSILO_AUTH_JWT_SECRET="$$secret" docker run -d \
			--name $(DOCKER_NAME) \
			--user "$$(id -u):$$(id -g)" \
			-p $(PORT):23333 \
			-v $(CURDIR)/data:/app/data \
			-v $(abspath $(CONFIG)):/app/config.toml:ro \
			-e HOME=/tmp/depsilo-home \
			-e DEPSILO_CONFIG=/app/config.toml \
			-e DEPSILO_AUTH_JWT_SECRET \
			--restart unless-stopped \
			$(DOCKER_IMAGE):$(DOCKER_TAG)
	@sleep 2
	@if curl -sf http://localhost:$(PORT)/health > /dev/null 2>&1; then \
		echo ">>> $(DOCKER_NAME) running  http://localhost:$(PORT)"; \
	else \
		echo ">>> container started, waiting for ready..."; \
		sleep 3; \
		curl -sf http://localhost:$(PORT)/health > /dev/null 2>&1 && \
			echo ">>> $(DOCKER_NAME) running  http://localhost:$(PORT)" || \
			{ echo ">>> FAILED — docker logs $(DOCKER_NAME)"; docker logs --tail 20 $(DOCKER_NAME); exit 1; }; \
	fi

docker-stop:                    ## Stop and remove the local container
	@docker rm -f $(DOCKER_NAME) 2>/dev/null || true

docker-logs:                    # compat: follow the container log
	docker logs -f $(DOCKER_NAME)

docker-shell:                   # compat: open a shell in the container
	docker exec -it $(DOCKER_NAME) sh

docker-status:                  # compat: show the container status
	@docker ps -f name=$(DOCKER_NAME) --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}\t{{.Size}}"
	@echo ""
	@curl -sf http://localhost:$(PORT)/health 2>/dev/null | python3 -m json.tool 2>/dev/null || echo "health: unreachable"

docker-compose-up:              # compat: start with Docker Compose
	PORT=$(PORT) $(COMPOSE) up -d
	@echo ">>> running at http://localhost:$(PORT)"

docker-compose-down:            # compat: stop Docker Compose
	$(COMPOSE) down

docker-test: docker-build docker-run  # compat: build, start and smoke-test the container
	@echo ""
	@echo "=== Smoke Test ==="
	@echo -n "  health:   " && curl -sf http://localhost:$(PORT)/health | python3 -c "import sys,json;d=json.load(sys.stdin);print(d.get('status','FAIL'))" 2>/dev/null || echo "FAIL"
	@echo -n "  pypi:     " && curl -sf -o /dev/null -w "%{http_code}" http://localhost:$(PORT)/pypi/simple/ && echo "" || echo "FAIL"
	@echo -n "  npm:      " && curl -sf -o /dev/null -w "%{http_code}" http://localhost:$(PORT)/npm/lodash 2>/dev/null && echo "" || echo "FAIL (may need upstream)"
	@echo -n "  go:       " && curl -sf -o /dev/null -w "%{http_code}" http://localhost:$(PORT)/go/github.com/gin-gonic/gin/@v/list 2>/dev/null && echo "" || echo "FAIL (may need upstream)"
	@echo -n "  maven:    " && curl -sf -o /dev/null -w "%{http_code}" http://localhost:$(PORT)/maven/ 2>/dev/null && echo "" || echo "FAIL (may need upstream)"
	@echo -n "  frontend: " && curl -sf -o /dev/null -w "%{http_code}" http://localhost:$(PORT)/ && echo "" || echo "FAIL"
	@echo ""
	@echo ">>> Done. Container still running. Use 'make docker-stop' to stop."


# ─── Release ──────────────────────────────────
.PHONY: release-dry-run release-check

release-dry-run: frontend        ## Simulate a goreleaser release locally (publishes nothing)
	goreleaser release --snapshot --clean --skip=publish

release-check:                   ## Check the goreleaser configuration
	goreleaser check

# ─── Clean, lint and verify ───────────────────
.PHONY: clean clean-all generate lint lint-go lint-web lint-i18n check verify verify-modules verify-build verify-web verify-ui security verify-scripts help

clean: stop docker-stop         ## Remove build output (keeps runtime data and the dev JWT)
	rm -rf $(BIN_DIR) $(DIST_DIR) $(WEB_DIST) $(DEV_LOG) $(PID_FILE)
	@echo ">>> clean done"

clean-all: clean                ## Also delete local runtime data and the dev JWT (irreversible)
	rm -rf data $(DEV_JWT_SECRET) $(DEV_JWT_SECRET).tmp.*
	@echo ">>> local runtime data removed"

lint: lint-go lint-web lint-i18n  ## Go, frontend and i18n static checks

generate:                       ## Regenerate the frontend API types and setup wizard upstreams
	$(GO_DEV_TOOL) tygo generate
	DEPSILO_UPDATE_GENERATED=1 go test ./internal/ecosystem -run TestSetupWizardDefaultsAreGeneratedFromTheCatalog -count=1

lint-go: prepare-go             # internal: gofmt, go vet, staticcheck, unreachable functions, generated API types
	@unformatted="$$(git ls-files --cached --others --exclude-standard -z -- '*.go' | \
		xargs -0 sh -c 'for file do [ ! -f "$$file" ] || gofmt -l "$$file"; done' sh)"; \
		test -z "$$unformatted" || { echo "gofmt required:"; echo "$$unformatted"; exit 1; }
	go vet $(GO_TEST_PKGS)
	$(GO_DEV_TOOL) staticcheck $(GO_PROD_PKGS)
	$(GO_DEV_TOOL) staticcheck -tags integration ./tests/...
	@unreachable="$$($(GO_DEV_TOOL) deadcode -test -tags integration $(GO_PROD_PKGS) ./tests/...)" || exit 1; \
		test -z "$$unreachable" || { echo "unreachable functions (delete them or reach them from a test):"; echo "$$unreachable"; exit 1; }
	@before="$$(mktemp)"; trap 'rm -f "$$before"' 0; cp $(API_CONTRACT_TS) "$$before"; \
		$(GO_DEV_TOOL) tygo generate || exit 1; cmp -s "$$before" $(API_CONTRACT_TS) || \
		{ echo "$(API_CONTRACT_TS) was stale and has been regenerated; review and commit it"; exit 1; }

lint-web:                       # internal: frontend ESLint and unused files, exports and dependencies
	$(NPM_RUN) lint
	$(NPM_RUN) lint:dead

lint-i18n:                      ## Check that zh.ts, en.ts and the t() calls agree
	@python3 scripts/i18n-audit.py

verify-web:                     # internal: frontend types, browser contracts and production build
	$(NPM_RUN) type-check:e2e
	$(NPM_RUN) test:unit
	$(NPM_RUN) build
	$(NPM_RUN) check:bundle

verify-modules:                 # internal: verify Go module integrity and tidiness
	go mod verify
	go mod tidy -diff
	cd tools && go mod verify && go mod tidy -diff

verify-build: prepare-go        # internal: compile the release CLI entry
	@output="$$(mktemp)"; trap 'rm -f "$$output"' 0; $(GO_BUILD) -o "$$output" ./cmd/depsilo

verify-ui:                      # internal: run the full Playwright browser suite
	$(NPM_RUN) test:ui

security: prepare-go            ## Scan Go and all frontend dependencies for vulnerabilities (needs network)
	go run golang.org/x/vuln/cmd/govulncheck@v1.6.0 $(GO_PROD_PKGS)
	python3 scripts/npm-audit-gate.py --web-dir $(WEB_DIR)

verify-scripts:                 # internal: installer, development and release script tests
	for script in install.sh scripts/*.sh; do bash -n "$$script" || exit 1; done
	bash scripts/test-exit-guard.sh
	bash scripts/test-install-checksum.sh
	bash scripts/test-makefile.sh
	bash scripts/test-make-dev-run.sh
	bash scripts/test-dev-service.sh
	bash scripts/test-dev-ui.sh
	node scripts/test-vite-proxy-routes.mjs
	bash scripts/test-release-tag.sh
	bash scripts/test-release-notes.sh
	bash scripts/test-release-promotion.sh
	bash scripts/test-release-workflow.sh
	bash scripts/test-install-linux.sh
	bash scripts/test-benchmark-install.sh
	python3 scripts/test-benchmark-cascade.py
	python3 scripts/test-npm-audit-gate.py
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s testground/offline-pypi -p 'test_*.py'

check: lint test verify-web verify-build test-ui  ## Normal local check before committing

verify: lint verify-modules test-full test-race test-integration verify-web verify-build verify-ui test-ui-production verify-scripts  ## Complete offline verification before pushing

# These aggregate targets share web/dist between Vite and Go's embed package.
# Keep their prerequisites serialized even when a caller passes `make -j`.
.NOTPARALLEL: check verify

# ─── Help ─────────────────────────────────────
help:                           ## Show this help
	@grep -E '^[a-zA-Z0-9_-]+:.*##' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*## "}; {printf "  \033[36m%-21s\033[0m %s\n", $$1, $$2}'
