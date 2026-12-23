#!/usr/bin/env bash
set -euo pipefail

# make prints paths below its physical CURDIR, so resolve the checkout the
# same way: the assertions compare both, and a checkout reached through a
# symlink (any directory under /tmp on macOS) would otherwise never match.
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
TMP=$(mktemp -d)
# shellcheck source=exit-guard.sh
source "$ROOT/scripts/exit-guard.sh"
trap 'exit_guard rm -rf "$TMP"' EXIT

fail() {
    echo "makefile test failed: $*" >&2
    exit 1
}

assert_contains() {
    local text=$1
    local expected=$2
    [[ "$text" == *"$expected"* ]] || fail "missing: $expected"
}

assert_before() {
    local text=$1
    local first=$2
    local second=$3
    local before_first before_second
    assert_contains "$text" "$first"
    assert_contains "$text" "$second"
    before_first=${text%%"$first"*}
    before_second=${text%%"$second"*}
    [[ ${#before_first} -lt ${#before_second} ]] \
        || fail "expected before: $first -> $second"
}

# Rewrite every occurrence of a literal path in a file. BSD sed has no
# in-place flag that is portable with GNU sed, and the paths replaced here are
# absolute, so the separator cannot collide with them.
substitute_in_file() {
    local file=$1
    local from=$2
    local to=$3
    sed "s|${from}|${to}|g" "$file" > "$file.tmp"
    mv "$file.tmp" "$file"
}

# The database is used only to keep the supported real-client inventory in
# sync; ordinary convenience targets are exercised by their owning tests.
make_db=$(make -C "$ROOT" -pn help)
default_ecosystems=(
    pypi apt npm go cargo maven rubygems composer nuget conda cran alpine helm huggingface
)
ecosystems=("${default_ecosystems[@]}" docker)
for ecosystem in "${ecosystems[@]}"; do
    target="test-docker-${ecosystem}"
    grep -Eq "^${target}:" <<<"$make_db" || fail "target not defined: $target"

    dockerfile="$ROOT/testground/docker-${ecosystem}/Dockerfile"
    [[ -f "$dockerfile" ]] || fail "missing fixture: $dockerfile"
    # Every stage of a multi-stage fixture declares the same argument.
    args=$(grep -E '^ARG ' "$dockerfile" | sort -u || true)
    [[ "$args" == "ARG DEPSILO_URL" ]] || fail "$target must expose only ARG DEPSILO_URL"
done

# The real-client server reads config.example.toml, which must serve the
# built-in Upstreams of every ecosystem that has them, plus the chart
# repository of the Helm fixture: Helm has no built-in one.
serves_builtin_upstreams() {
    awk -v table="[$1]" '
        $0 == table { inside = 1; next }
        /^\[/ { inside = 0 }
        inside && /^builtin_upstreams[[:space:]]*=[[:space:]]*true([[:space:]]|$)/ { found = 1 }
        END { exit !found }
    ' "$ROOT/config.example.toml"
}
for ecosystem in "${default_ecosystems[@]}"; do
    [[ "$ecosystem" != helm ]] || continue
    serves_builtin_upstreams "$ecosystem" \
        || fail "config.example.toml must serve the built-in $ecosystem Upstreams for real-client E2E"
done
if grep -Eq '^\[(helm|\[helm\.upstreams\])\]' "$ROOT/config.example.toml"; then
    fail "config.example.toml must leave Helm off: it has no built-in chart repository"
fi
grep -Fxq '[[helm.upstreams]]' "$ROOT/testground/docker-helm/upstream.toml" \
    || fail "the Helm fixture must name the chart repository the real-client server serves"
if grep -Eq '^[[:space:]]*proxy[[:space:]]*=[[:space:]]*"http://127\.0\.0\.1:7890"' \
    "$ROOT/config.example.toml"; then
    fail "config.example.toml must not require an operator loopback proxy"
fi

route_contracts=(
    'pypi|/pypi/simple/' 'apt|/apt' 'npm|/npm/' 'go|/go'
    'cargo|/crates/' 'maven|/maven' 'rubygems|/rubygems/'
    'composer|/composer' 'nuget|/nuget/v3/index.json'
    'conda|/conda/pkgs/main' 'cran|/cran/' 'alpine|/alpine/'
    'helm|/helm' 'huggingface|/huggingface' 'docker|registry-mirrors'
)
# A fixture may build its client URLs in a shell helper its Dockerfile
# sources, as the PyPI fixture's lib.sh does.
for contract in "${route_contracts[@]}"; do
    ecosystem=${contract%%|*}
    route=${contract#*|}
    grep -rFq --include=Dockerfile --include='*.sh' "$route" "$ROOT/testground/docker-${ecosystem}" \
        || fail "docker-${ecosystem} lost route contract: $route"
done

# The README names npm, pnpm, Yarn and Bun as supported clients, and the npm
# fixture is the only place the last three run. Outside its comments it must
# keep installing an exact major.minor.patch version of each (a shorter
# version is a range to npm), and keep the fresh install, the install from a
# lockfile and the existing-lockfile case, each on a cold client cache.
npm_fixture=$(grep -Ev '^[[:space:]]*#' "$ROOT/testground/docker-npm/Dockerfile")
npm_client_pins=(
    'pnpm=pnpm@[0-9]+' 'yarn-classic=yarn@1'
    'yarn-berry=@yarnpkg/cli-dist@[0-9]+' 'bun=bun@[0-9]+'
)
for pin in "${npm_client_pins[@]}"; do
    grep -Eq "(^|[[:space:]])${pin}\.[0-9]+\.[0-9]+([[:space:];]|$)" <<<"$npm_fixture" \
        || fail "docker-npm lost a pinned client: ${pin%%=*}"
done
npm_client_steps=(
    'cold_start && npm install --no-audit --no-fund --no-progress lodash@'
    'if npm ci '
    'unsigned_tarball_refused '
    'npm install --package-lock-only --omit-lockfile-registry-resolved '
    'cold_start && pnpm add lodash@'
    'cold_start && pnpm install --frozen-lockfile'
    'cold_start && yarn-classic add lodash@'
    'cold_start && yarn-classic install --frozen-lockfile'
    'cold_start && yarn-berry add lodash@'
    'cold_start && yarn-berry install --immutable'
    'cold_start && bun add lodash@'
    'cold_start && bun install --frozen-lockfile'
)
for step in "${npm_client_steps[@]}"; do
    grep -Fq -e "$step" <<<"$npm_fixture" || fail "docker-npm lost a client step: $step"
done
# npm ci runs twice on a cold cache: from the lockfile of the fresh install,
# and from the rewritten existing lockfile.
[[ $(grep -Fc 'cold_start && npm ci ' <<<"$npm_fixture") -ge 2 ]] \
    || fail "docker-npm lost a client step: cold_start && npm ci"

EMBED_DIST="$TMP/web-dist"
make -s -C "$ROOT" prepare-go WEB_DIST="$EMBED_DIST"
[[ -s "$EMBED_DIST/index.html" ]] || fail "prepare-go did not create the embed placeholder"

printf '%s\n' 'keep-existing-dist' > "$EMBED_DIST/index.html"
make -s -C "$ROOT" prepare-go WEB_DIST="$EMBED_DIST"
[[ "$(cat "$EMBED_DIST/index.html")" == 'keep-existing-dist' ]] \
    || fail "prepare-go overwrote an existing frontend build"

all_dry_run=$(make -n -C "$ROOT" test-e2e DEPSILO_URL=http://127.0.0.1:24444)
for ecosystem in "${default_ecosystems[@]}"; do
    assert_contains "$all_dry_run" "-t depsilo-test-${ecosystem} testground/docker-${ecosystem}"
done
assert_contains "$all_dry_run" 'scripts/dev-service.sh start'
e2e_state_dir="$ROOT/.test-e2e-state"
e2e_config="cat config.example.toml \"testground/docker-helm/upstream.toml\" > \"$e2e_state_dir/config.toml\""
assert_contains "$all_dry_run" "$e2e_config"
assert_contains "$all_dry_run" "DEPSILO_CONFIG=\"$e2e_state_dir/config.toml\""
assert_before "$all_dry_run" "bash scripts/e2e-state.sh prepare \"$e2e_state_dir\"" "$e2e_config"
# Measured groups pick their member from the first probes, so the clients
# start only after them.
assert_before "$all_dry_run" 'scripts/dev-service.sh start' \
    "bash scripts/wait-upstreams-observed.sh \"${DEV_URL:-http://localhost:${PORT:-23333}}\" 60"
if [[ "$all_dry_run" == *'e2e-origin-first'* ]]; then
    fail "real-client E2E must serve the measured built-in groups, not a reordered copy"
fi
assert_contains "$all_dry_run" "bash scripts/e2e-state.sh prepare \"$e2e_state_dir\""
assert_contains "$all_dry_run" "HOME=\"$e2e_state_dir/home\""
assert_contains "$all_dry_run" "DEPSILO_DEV_JWT_FILE=\"$e2e_state_dir/.dev-jwt-secret\""
# The relative paths of the copied config.example.toml resolve against its
# directory, the state directory; a variable would only repeat them.
for variable in DEPSILO_DATABASE_DSN DEPSILO_STORAGE_PATH DEPSILO_COMPILE_CACHE_STORAGE_PATH; do
    if [[ "$all_dry_run" == *"$variable="* ]]; then
        fail "real-client E2E sets $variable; the state paths of its config.toml already lie in $e2e_state_dir"
    fi
done
assert_contains "$all_dry_run" "\"$e2e_state_dir/.server.pid\" \"$e2e_state_dir/.dev.log\""
e2e_state_guard="bash scripts/e2e-state.sh guard \"$e2e_state_dir\""
e2e_service_stop="bash scripts/dev-service.sh stop \"./bin/depsilo\" \"$e2e_state_dir/.server.pid\""
assert_before "$all_dry_run" "$e2e_state_guard" "$e2e_service_stop"
if [[ "$all_dry_run" == *'scripts/dev-service.sh stop "./bin/depsilo" ".server.pid"'* ]]; then
    fail "real-client E2E must not stop the operator development service"
fi
assert_contains "$all_dry_run" "trap 'bash scripts/dev-service.sh stop"
assert_contains "$all_dry_run" "bash scripts/e2e-state.sh clean \"$e2e_state_dir\""
if [[ "$all_dry_run" == *"rm -rf \"$e2e_state_dir\""* ]]; then
    fail "real-client E2E must clean state only through the guarded seam"
fi
if [[ "$all_dry_run" == *"npm --prefix web run build"* ]]; then
    fail "real-client E2E must not build the frontend"
fi
if [[ "$all_dry_run" == *"depsilo-test-docker testground/docker-docker"* ]]; then
    fail "docker registry E2E must remain opt-in"
fi

e2e_clean_dry_run=$(make -n -C "$ROOT" test-clean)
assert_before "$e2e_clean_dry_run" "$e2e_state_guard" "$e2e_service_stop"
assert_contains "$e2e_clean_dry_run" "bash scripts/e2e-state.sh clean \"$e2e_state_dir\""
if grep -Eq '^rm -rf ([^[:space:]]+[[:space:]]+)*data([[:space:]]|$)' <<<"$e2e_clean_dry_run"; then
    fail "test-clean must not remove operator runtime data"
fi

unsafe_e2e_clean_dry_run=$(make -n -C "$ROOT" test-clean \
    E2E_STATE_DIR=/ E2E_HOME=/ E2E_JWT_SECRET=/ \
    E2E_PID_FILE=/ E2E_LOG=/)
assert_contains "$unsafe_e2e_clean_dry_run" \
    "bash scripts/e2e-state.sh clean \"$e2e_state_dir\""
if [[ "$unsafe_e2e_clean_dry_run" == *'rm -rf "/"'* ]] \
    || [[ "$unsafe_e2e_clean_dry_run" == *'find "/"'* ]]; then
    fail "E2E_STATE_DIR=/ produced a broad delete"
fi

e2e_state_script="$ROOT/scripts/e2e-state.sh"
[[ -x "$e2e_state_script" ]] || fail "missing executable E2E state safety seam"
unsafe_cleanup_sentinel="$TMP/e2e-state-clean-sentinel"
printf '%s\n' keep > "$unsafe_cleanup_sentinel"
if "$e2e_state_script" clean / >/dev/null 2>&1; then
    fail "E2E state safety seam accepted root as its cleanup target"
fi
[[ "$(cat "$unsafe_cleanup_sentinel")" == keep ]] \
    || fail "unsafe E2E cleanup touched data outside its reserved state root"

guard_fixture_root="$TMP/e2e-guard-fixture"
mkdir -p "$guard_fixture_root/scripts"
cp "$e2e_state_script" "$guard_fixture_root/scripts/e2e-state.sh"
guard_fixture_state="$guard_fixture_root/.test-e2e-state"
"$guard_fixture_root/scripts/e2e-state.sh" guard "$guard_fixture_state" \
    || fail "E2E state guard rejected an absent reserved state root"
mkdir -m 0700 "$guard_fixture_state"
if guard_error=$("$guard_fixture_root/scripts/e2e-state.sh" guard "$guard_fixture_state" 2>&1); then
    fail "E2E state guard accepted an unowned reserved state root"
fi
assert_contains "$guard_error" 'does not contain the ownership marker'
printf '%s\n' depsilo-real-client-e2e-state-v1 \
    > "$guard_fixture_state/.owned-by-depsilo-real-client-e2e"
"$guard_fixture_root/scripts/e2e-state.sh" guard "$guard_fixture_state" \
    || fail "E2E state guard rejected its valid ownership marker"

registry_dry_run=$(make -n -C "$ROOT" test-docker-docker DEPSILO_URL=http://127.0.0.1:24444)
assert_contains "$registry_dry_run" "--build-arg DEPSILO_URL=http://127.0.0.1:24444"
assert_contains "$registry_dry_run" "docker run --rm --privileged"
assert_before "$registry_dry_run" "second clean Docker client did not hit Depsilo cache" "/smoke.sh direct"

# The docker:dind entrypoint assigns DOCKER_HOST=tcp://docker:2375 before the
# fixture starts its nested daemon. Exercise the actual generated smoke script
# with Docker itself stubbed at the system boundary: it must select the local
# Unix socket and reach the real-client pull step.
dind_dockerfile="$ROOT/testground/docker-docker/Dockerfile"
dind_smoke_escaped=$(sed -n "s|^RUN printf '\\(.*\\)' > /smoke.sh && chmod +x /smoke.sh$|\\1|p" "$dind_dockerfile")
[[ -n "$dind_smoke_escaped" ]] || fail "docker dind smoke script is not testable"
dind_smoke="$TMP/docker-dind-smoke.sh"
printf '%b' "$dind_smoke_escaped" > "$dind_smoke"
dind_log="$TMP/docker-dind-dockerd.log"
substitute_in_file "$dind_smoke" "/var/log/dockerd.log" "$dind_log"
dind_registry_host="$TMP/docker-dind-registry-host"
printf 'depsilo.example:23333' > "$dind_registry_host"
substitute_in_file "$dind_smoke" "/registry-host" "$dind_registry_host"
dind_pull_marker="$TMP/docker-dind-pull"
dind_direct_marker="$TMP/docker-dind-direct"
for dind_mode in "" direct; do
if ! dind_smoke_output=$(
    export DOCKER_HOST=tcp://docker:2375
    dockerd() { :; }
    sleep() { :; }
    tail() { :; }
    docker() {
        if [[ "${DOCKER_HOST:-}" != "unix:///var/run/docker.sock" ]]; then
            echo "docker client used ${DOCKER_HOST:-<unset>} instead of nested daemon socket" >&2
            return 1
        fi
        # bash 3.2 ends a command substitution at the first unmatched ")",
        # so every pattern here needs its opening parenthesis.
        case "$*" in
            (info) ;;
            ('pull alpine:3.18') : > "$dind_pull_marker" ;;
            ('image inspect alpine:3.18') ;;
            ('image inspect depsilo.example:23333/library/busybox:1.36') ;;
            ('pull depsilo.example:23333/library/busybox:1.36') : > "$dind_direct_marker" ;;
            (*) echo "unexpected docker command: $*" >&2; return 1 ;;
        esac
    }
    # shellcheck disable=SC1090 -- generated directly from the owned fixture.
    source "$dind_smoke" "$dind_mode"
  2>&1
); then
    fail "docker dind smoke did not bind its nested daemon: $dind_smoke_output"
fi
# The counters of the mirror run must not include a pull by host name, which
# reaches Depsilo even when the mirror is not used.
[[ -n "$dind_mode" || ! -f "$dind_direct_marker" ]] \
    || fail "docker dind smoke pulls by host name in the run that proves the mirror"
done
[[ -f "$dind_pull_marker" ]] \
    || fail "docker dind smoke did not pull an unqualified Hub image through the configured mirror"
[[ -f "$dind_direct_marker" ]] \
    || fail "docker dind smoke did not pull an image by naming Depsilo's host"

# Release qualification runs the offline acceptance through make: the target
# must build the connected instance's binary before the script uses it.
offline_dry_run=$(make -n -C "$ROOT" test-offline-acceptance)
assert_before "$offline_dry_run" '-o bin/depsilo ./cmd/depsilo' 'bash scripts/offline-acceptance.sh'

compiler_cache_dry_run=$(make -n -C "$ROOT" test-compiler-cache \
    COMPILER_CACHE_ENDPOINT=http://127.0.0.1:23333/ccache/v1/test \
    COMPILER_CACHE_TOKEN=sentinel-compiler-cache-token)
assert_contains "$compiler_cache_dry_run" "bash scripts/test-compiler-cache.sh"
if [[ "$compiler_cache_dry_run" == *"sentinel-compiler-cache-token"* ]] \
    || [[ "$compiler_cache_dry_run" == *"/ccache/v1/test"* ]]; then
    fail "test-compiler-cache must not expose endpoint or token in process arguments"
fi


docker_run=$(make -n -C "$ROOT" docker-run CONFIG=config.toml DEV_JWT_SECRET=.dev-jwt-secret)
assert_contains "$docker_run" 'DEPSILO_AUTH_JWT_SECRET="$secret" docker run'
assert_contains "$docker_run" '--user "$(id -u):$(id -g)"'
assert_contains "$docker_run" '-e HOME=/tmp/depsilo-home'
if [[ "$docker_run" == *"cp config.example.toml"* ]]; then
    fail "docker-run must not create a production-like config as a side effect"
fi

docker_stop_dry_run=$(make -n -C "$ROOT" docker-stop)
if [[ "$docker_stop_dry_run" == *curl* ]]; then
    fail "make docker-stop must not send requests to the service on PORT"
fi

# The race detector covers every package that starts goroutines or guards
# state with a mutex. Two are exceptions: internal/cli and internal/tray are
# process and desktop glue whose concurrency is one signal or menu loop.
race_packages=$(make -pn -C "$ROOT" help | sed -n 's/^GO_RACE_PKGS := //p')
[[ -n "$race_packages" ]] || fail "GO_RACE_PKGS is not readable from the Makefile"
concurrent_directories=$(cd "$ROOT" && git ls-files -co --exclude-standard -- 'internal/*.go' \
    | grep -v '_test\.go$' \
    | while IFS= read -r file; do [[ ! -f "$file" ]] || printf '%s\0' "$file"; done \
    | xargs -0 grep -lE '^[[:space:]]*go (func|[[:alnum:]_.]+)\(|sync\.(RW)?Mutex' \
    | xargs -n 1 dirname | sort -u)
grep -qx internal/cache <<<"$concurrent_directories" \
    || fail "the search for packages that own goroutines or a mutex finds nothing"
while IFS= read -r directory; do
    case "$directory" in internal/cli|internal/tray) continue ;; esac
    covered=
    for package in $race_packages; do
        package=${package#./}
        if [[ "$directory" == "$package" || ( "$package" == */... && "$directory/" == "${package%...}"* ) ]]; then
            covered=1
            break
        fi
    done
    [[ -n "$covered" ]] || fail "$directory owns goroutines or a mutex: add it to GO_RACE_PKGS in the Makefile"
done <<<"$concurrent_directories"

clean_dry_run=$(make -n -C "$ROOT" clean)
if grep -Eq '^rm -rf ([^[:space:]]+[[:space:]]+)*data([[:space:]]|$)' <<<"$clean_dry_run"; then
    fail "make clean still removes local runtime data"
fi
if grep -Fq '.dev-jwt-secret' <<<"$clean_dry_run"; then
    fail "make clean still removes the development JWT"
fi
assert_contains "$clean_dry_run" "rm -rf bin dist web/dist"

clean_all_dry_run=$(make -n -C "$ROOT" clean-all)
grep -Eq '^rm -rf ([^[:space:]]+[[:space:]]+)*data([[:space:]]|$)' <<<"$clean_all_dry_run" \
    || fail "make clean-all no longer removes local runtime data"
assert_contains "$clean_all_dry_run" '.dev-jwt-secret'

# verify-scripts begins by syntax-checking the installer and every script.
# "bash -n a.sh b.sh" reads only a.sh and passes the rest to it as arguments,
# so run the real recipe where one script does not parse: it must name that
# script and stop before the first test. The broken script sorts between two
# valid ones: a loop that only reports its last check would pass over it.
# Flags of the make invocation that runs this test, such as -i or -n, must
# not reach it.
syntax_fixture="$TMP/syntax-gate"
mkdir -p "$syntax_fixture/scripts"
cp "$ROOT/Makefile" "$syntax_fixture/Makefile"
printf '%s\n' '#!/usr/bin/env bash' 'echo ok' > "$syntax_fixture/install.sh"
cp "$syntax_fixture/install.sh" "$syntax_fixture/scripts/a-valid.sh"
printf '%s\n' '#!/usr/bin/env bash' 'if true; then' > "$syntax_fixture/scripts/b-broken.sh"
cp "$syntax_fixture/install.sh" "$syntax_fixture/scripts/c-valid.sh"
if syntax_gate_output=$(env -u MAKEFLAGS -u MFLAGS \
    make -C "$syntax_fixture" --no-print-directory verify-scripts 2>&1); then
    fail "verify-scripts accepted a script that does not parse"
fi
assert_contains "$syntax_gate_output" 'scripts/b-broken.sh: line '
if [[ "$syntax_gate_output" == *'bash scripts/test-'* ]]; then
    fail "verify-scripts ran its tests after a script failed the syntax check: $syntax_gate_output"
fi

# A bare "make" prints the help, so its target descriptions are the first
# text a new contributor reads; keep them English. In the C locale,
# [:print:] and [:cntrl:] together cover every ASCII byte.
help_output=$(make -s -C "$ROOT" help)
[[ "$(make -s -C "$ROOT")" == "$help_output" ]] || fail "help is no longer the default target"
assert_contains "$help_output" 'verify'
if non_ascii=$(LC_ALL=C grep '[^[:print:][:cntrl:]]' <<<"$help_output"); then
    fail "make help prints non-ASCII descriptions: $non_ascii"
fi

metadata=$(make -s -C "$ROOT" version \
    VERSION=1.2.3 COMMIT=abc123 BUILD_DATE=2026-01-01T00:00:00Z)
[[ "$metadata" == $'version=1.2.3\ncommit=abc123\nbuild_date=2026-01-01T00:00:00Z' ]] \
    || fail "build metadata overrides are no longer reproducible"

echo "makefile workflow tests passed"
exit_guard_complete
