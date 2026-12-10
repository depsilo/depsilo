#!/usr/bin/env bash
# Offline delivery acceptance, the release gate in RELEASE_CHECKLIST.md, end
# to end on one Docker host (testground/offline-pypi/README.md explains it):
#
#  1. Build the candidate: the official image from the repository's Dockerfile.
#  2. A connected instance, the depsilo binary with a throwaway state directory,
#     signs with a key from `depsilo distribution keygen`. Its administrator
#     makes a read-write API token; `distribution prepare` resolves the
#     fixture's pinned closure and `distribution export` writes the bundle.
#  3. The target runs the candidate image, attached only to a network made with
#     `docker network create --internal`, with `[offline] enabled = true` and
#     the exporter's public key trusted. The bundle is imported with
#     `--activate`, and the target is recreated and checked.
#  4. testground/offline-pypi/run.py installs the closure from the target, and
#     the target's access log must show each wheel delivered from the set.
#
# Every container, network, volume and image the run creates is removed on
# exit, also after a failure; the output directory is kept.
#
# Environment:
#   OFFLINE_ACCEPTANCE_OUT     new output directory, kept: evidence/ and logs/
#                              (default /tmp/depsilo-offline-evidence-<UTC time>)
#   OFFLINE_ACCEPTANCE_WORK    new scratch directory, deleted on exit
#                              (default: a new directory under $TMPDIR)
#   OFFLINE_ACCEPTANCE_PORT    loopback port of the connected instance
#                              (default: the first free one of 24840-24849)
#   OFFLINE_ACCEPTANCE_BINARY  depsilo binary of the connected instance
#                              (default bin/depsilo, which
#                              `make test-offline-acceptance` builds)
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
fixture="$root/testground/offline-pypi"
binary=${OFFLINE_ACCEPTANCE_BINARY:-$root/bin/depsilo}
out=${OFFLINE_ACCEPTANCE_OUT:-/tmp/depsilo-offline-evidence-$(date -u +%Y%m%dT%H%M%SZ)}
[[ "$out" == /* ]] || out="$PWD/$out"
evidence="$out/evidence"
procedure="$evidence/procedure"
logs="$out/logs"
set_name=offline-pypi
admin_user=acceptance-admin
token_request='{"name":"offline acceptance","permissions":"readwrite","ttl_days":1}'
started_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
run_id=$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
label="depsilo.offline-acceptance=$run_id"
image="depsilo-oa-candidate:$run_id"
network="depsilo-oa-net-$run_id"
volume="depsilo-oa-state-$run_id"
target="depsilo-oa-target-$run_id"
index_url="http://$target:23333/pypi/simple/"

# Run state, read by cleanup. A resource is marked before the command that
# creates it: a signal can arrive after that command and before the next one,
# and cleanup removes only the marked resources that exist.
current_step=start
outcome=failed
out_created=false
work=''
server_pid=''
target_used=false
network_used=false
volume_used=false
image_used=false
commit='' version='' image_id='' docker_server='' binary_version=''
client_image='' set_id='' key_id='' public_key=''

# shellcheck source=exit-guard.sh
source "$root/scripts/exit-guard.sh"

fail() {
    echo "offline acceptance: $*" >&2
    exit 1
}

step() {
    current_step=$1
    printf '\n==> %s\n' "$1"
}

stop_server() {
    # A signal right after the start comes before $! is recorded; the server
    # is this script's only background job.
    [[ -n "$server_pid" ]] || server_pid=$(jobs -p | head -n 1)
    [[ -n "$server_pid" ]] || return 0
    if kill -0 "$server_pid" 2>/dev/null; then
        kill -TERM "$server_pid" 2>/dev/null || true
        for _ in $(seq 1 150); do
            kill -0 "$server_pid" 2>/dev/null || break
            sleep 0.1
        done
        if kill -0 "$server_pid" 2>/dev/null; then
            kill -KILL "$server_pid" 2>/dev/null || true
        fi
    fi
    wait "$server_pid" 2>/dev/null || true
    server_pid=''
}

# remove_target NAME keeps the target's log as logs/NAME, then removes the
# container.
remove_target() {
    [[ "$target_used" == true ]] && docker container inspect "$target" >/dev/null 2>&1 || return 0
    docker logs "$target" >"$logs/$1" 2>&1 || true
    docker rm --force "$target" >/dev/null 2>&1 || echo "could not remove container $target" >&2
}

# remove_marked USED KIND NAME: remove the Docker object KIND (network,
# volume or image) called NAME when USED is true and it exists.
remove_marked() {
    [[ "$1" == true ]] && docker "$2" inspect "$3" >/dev/null 2>&1 || return 0
    docker "$2" rm "$3" >/dev/null 2>&1 || echo "could not remove $2 $3" >&2
}

write_summary() {
    python3 -I - "$evidence/acceptance.json" \
        outcome "$outcome" failed_step "$([[ "$outcome" == passed ]] || echo "$current_step")" \
        started_at "$started_at" finished_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        commit "$commit" version "$version" docker_server "$docker_server" \
        candidate_image "$image" candidate_image_id "$image_id" \
        connected_binary "$binary_version" client_image "$client_image" \
        set_name "$set_name" set_id "$set_id" signer_key_id "$key_id" \
        trusted_public_key "$public_key" target_container "$target" \
        network "$network" index_url "$index_url" <<'PY'
import json
import sys

path, fields = sys.argv[1], sys.argv[2:]
summary = {fields[i]: fields[i + 1] or None for i in range(0, len(fields), 2)}
with open(path, "w") as report:
    json.dump(summary, report, indent=2)
    report.write("\n")
PY
}

cleanup() {
    stop_server
    remove_target target.log
    # One-off containers run with --rm; these remove one a signal interrupted.
    docker rm --force "depsilo-oa-version-$run_id" "depsilo-oa-seed-$run_id" >/dev/null 2>&1 || true
    remove_marked "$network_used" network "$network"
    remove_marked "$volume_used" volume "$volume"
    remove_marked "$image_used" image "$image"
    if [[ -n "$work" && "$work" == /*/* && -d "$work" ]]; then
        rm -rf -- "$work"
    fi
    if [[ "$out_created" == true ]]; then
        write_summary || true
        if [[ "$outcome" == passed ]]; then
            printf '\nOffline delivery acceptance passed; evidence: %s\n' "$out"
        else
            printf '\nOffline delivery acceptance failed at: %s\nEvidence and logs: %s\n' "$current_step" "$out" >&2
        fi
    fi
}

trap 'exit_guard cleanup' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# json_value FILE PATH: print the value at PATH, a Python subscript chain
# such as '["set"]["id"]', of the JSON document in FILE.
json_value() {
    python3 -I -c 'import json, sys
value = eval("doc" + sys.argv[2], {"doc": json.load(open(sys.argv[1]))})
print(value if isinstance(value, str) else json.dumps(value))' "$1" "$2"
}

# expect FILE CONDITION MESSAGE [ARG...]: stop unless the Python CONDITION
# holds for the JSON document doc in FILE; the ARGs are arg[0], arg[1], ...
expect() {
    local file=$1 condition=$2 message=$3
    shift 3
    python3 -I -c 'import json, sys
doc = json.load(open(sys.argv[1]))
sys.exit(0 if eval("(" + sys.argv[2] + ")", {"doc": doc, "arg": sys.argv[3:]}) else 1)' \
        "$file" "$condition" "$@" || fail "$message; see $file"
}

# record NAME COMMAND...: run COMMAND, keep its standard output as the
# evidence file procedure/NAME, and stop when it fails.
record() {
    local file="$procedure/$1" status=0
    shift
    "$@" >"$file" || status=$?
    if [[ "$status" -ne 0 ]]; then
        cat "$file" >&2
        fail "$current_step: the command exited with status $status"
    fi
}

# toml_string VALUE: VALUE as a TOML basic string.
toml_string() {
    python3 -I -c 'import json, sys; print(json.dumps(sys.argv[1]))' "$1"
}

start_target() {
    target_used=true
    docker run --detach --pull=never --name "$target" --label "$label" \
        --network "$network" --network-alias "$target" \
        --volume "$volume:/root/.depsilo" "$@" "$image" >/dev/null
}

wait_target_ready() {
    for _ in $(seq 1 120); do
        if [[ "$(docker inspect --format '{{.State.Running}}' "$target" 2>/dev/null)" != true ]]; then
            docker logs "$target" 2>&1 | tail -n 40 >&2 || true
            fail "the target container stopped during startup"
        fi
        if docker exec "$target" wget -q -O /dev/null http://127.0.0.1:23333/ready 2>/dev/null; then
            return 0
        fi
        sleep 0.5
    done
    fail "the target was not ready within 60 seconds"
}

# target_cli ARG...: the target's own CLI with its API token, through
# docker exec; the token reaches the container through the environment.
target_cli() {
    (
        DEPSILO_TOKEN=$(cat "$secrets/target-token")
        export DEPSILO_TOKEN
        exec docker exec -e DEPSILO_TOKEN "$target" depsilo "$@"
    )
}

# target_api PATH: GET PATH from the target's Admin API with its API token.
target_api() {
    (
        DEPSILO_TOKEN=$(cat "$secrets/target-token")
        export DEPSILO_TOKEN
        exec docker exec -e DEPSILO_TOKEN "$target" sh -c \
            'exec wget -q -O - --header "Authorization: Bearer $DEPSILO_TOKEN" "http://127.0.0.1:23333$1"' \
            target-api "$1"
    )
}

# deliveries_recorded: whether the target's access log in
# procedure/target-access-log.json shows every wheel of the set delivered
# whole from the set itself.
deliveries_recorded() {
    python3 -I - "$procedure/target-access-log.json" "$procedure/set.json" <<'PY'
import json
import sys

rows = json.load(open(sys.argv[1]))["items"]
manifest = json.load(open(sys.argv[2]))["manifest"]
source = "distribution:%s@%s" % (manifest["name"], manifest["revision"])
delivered = {row["cache_key"].rsplit("/", 1)[-1]: row["bytes_sent"] for row in rows
             if row["upstream"] == source and row["status_code"] == 200 and row["cache_key"].endswith(".whl")}
expected = {item["filename"]: item["size"] for item in manifest["objects"]}
sys.exit(0 if delivered == expected else 1)
PY
}

for tool in docker python3 curl git od; do
    command -v "$tool" >/dev/null 2>&1 || fail "$tool is required"
done
[[ -x "$binary" ]] || fail "the connected instance's binary is missing: $binary; make test-offline-acceptance builds it"
[[ ! -e "$out" ]] || fail "$out already exists; the output directory must be new"
mkdir -p "$(dirname "$out")"
mkdir -m 0755 "$out"
out_created=true
mkdir -p "$procedure" "$logs"
if [[ -n "${OFFLINE_ACCEPTANCE_WORK:-}" ]]; then
    [[ "$OFFLINE_ACCEPTANCE_WORK" == /*/* ]] || fail "OFFLINE_ACCEPTANCE_WORK must be an absolute path below /"
    [[ ! -e "$OFFLINE_ACCEPTANCE_WORK" ]] || fail "$OFFLINE_ACCEPTANCE_WORK already exists; the work directory must be new"
    mkdir -m 0700 "$OFFLINE_ACCEPTANCE_WORK"
    work=$OFFLINE_ACCEPTANCE_WORK
else
    tmp_base=${TMPDIR:-/tmp}
    work=$(mktemp -d "${tmp_base%/}/depsilo-offline-work.XXXXXX")
fi
secrets="$work/secrets"
mkdir -m 0700 "$secrets" "$work/home" "$work/connected" "$work/transfer"

port=${OFFLINE_ACCEPTANCE_PORT:-}
if [[ -z "$port" ]]; then
    for candidate in $(seq 24840 24849); do
        if ! (exec 9<>"/dev/tcp/127.0.0.1/$candidate") 2>/dev/null; then
            port=$candidate
            break
        fi
    done
    [[ -n "$port" ]] || fail "no free port in 24840-24849; set OFFLINE_ACCEPTANCE_PORT"
fi
[[ "$port" =~ ^[0-9]+$ ]] || fail "OFFLINE_ACCEPTANCE_PORT must be a port number"
origin="http://127.0.0.1:$port"
docker_server=$(docker version --format '{{.Server.Version}}') || fail "the Docker engine is not reachable"
# depsilo runs with a clean environment, so name the engine the docker CLI
# reaches from here; DOCKER_HOST or the current context decides it.
docker_host=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
# Every depsilo command runs with this environment alone, so it can reach
# neither another instance's state nor its credentials. It is an array, not a
# function: a backgrounded function would be a subshell, and $! its PID.
depsilo_env=(env -i "PATH=$PATH" "HOME=$work/home" "TMPDIR=$work"
    "DEPSILO_SERVER_PORT=$port" "DEPSILO_SERVER_HOST=127.0.0.1"
    "DEPSILO_CONFIG=$work/connected/config.toml" "DEPSILO_URL=$origin"
    "DOCKER_HOST=$docker_host")
depsilo=("${depsilo_env[@]}" "$binary")
cd "$root"
commit=$(git rev-parse HEAD)
version=$(git describe --tags --match 'v[0-9]*.[0-9]*.[0-9]*' --always --dirty | sed 's/^v//')

step "Build the candidate image $image from the Dockerfile"
image_used=true
if ! docker build --progress=plain --label "$label" \
    --build-arg "VERSION=$version" --build-arg "COMMIT=$(git rev-parse --short HEAD)" \
    --build-arg "BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --tag "$image" "$root" >"$logs/image-build.log" 2>&1; then
    tail -n 40 "$logs/image-build.log" >&2
    fail "the candidate image did not build; see $logs/image-build.log"
fi
image_id=$(docker image inspect --format '{{.Id}}' "$image")
docker run --rm --pull=never --network none --name "depsilo-oa-version-$run_id" "$image" version

step "Acquire the fixture's client image"
client_image=$(json_value "$fixture/profile.json" '["client_image"]')
platform=$(json_value "$fixture/profile.json" '["platform"]')
docker pull --quiet --platform "$platform" "$client_image"
# run.py never pulls and selects the platform with image inspect --platform.
[[ "$(docker image inspect --platform "$platform" --format '{{.Os}}/{{.Architecture}}' "$client_image")" == "$platform" ]] ||
    fail "Docker cannot inspect the $platform client image by platform, which run.py needs"

step "Start the connected instance on $origin"
binary_version=$("${depsilo[@]}" version)
record keygen.json "${depsilo[@]}" distribution keygen \
    --out "$work/connected/transfer-signing-key.pem" --json
public_key=$(json_value "$procedure/keygen.json" '["public_key"]')
key_id=$(json_value "$procedure/keygen.json" '["key_id"]')
signing_key_file=$(json_value "$procedure/keygen.json" '["private_key_file"]')
cat >"$work/connected/config.toml" <<EOF
# Connected instance of the offline delivery acceptance run.
[pypi]
builtin_upstreams = true

[distribution]
enabled = true
transfer_signing_key_file = $(toml_string "$signing_key_file")
EOF
(umask 077 && python3 -I -c 'import secrets; print("Oa-" + secrets.token_hex(16))' >"$secrets/admin-password")
# The password reaches the server through its environment, never argv.
"${depsilo_env[@]}" "DEPSILO_ADMIN_USERNAME=$admin_user" bash -c \
    'DEPSILO_ADMIN_PASSWORD=$(cat "$1"); export DEPSILO_ADMIN_PASSWORD; exec "$2" serve' \
    connected-serve "$secrets/admin-password" "$binary" >"$logs/connected.log" 2>&1 &
server_pid=$!
ready=false
for _ in $(seq 1 120); do
    if ! kill -0 "$server_pid" 2>/dev/null; then
        tail -n 40 "$logs/connected.log" >&2
        fail "the connected instance exited during startup"
    fi
    if curl --fail --silent --max-time 2 "$origin/ready" >/dev/null 2>&1; then
        ready=true
        break
    fi
    sleep 0.5
done
[[ "$ready" == true ]] || fail "the connected instance was not ready within 60 seconds"
# A listener left by another process would also answer; this one must run.
kill -0 "$server_pid" 2>/dev/null || fail "another process answers on $origin"
bash scripts/wait-upstreams-observed.sh "$origin" 60

step "Create a read-write API token on the connected instance"
python3 -I -c 'import json, sys
print(json.dumps({"username": sys.argv[1], "password": open(sys.argv[2]).read().strip()}))' \
    "$admin_user" "$secrets/admin-password" >"$secrets/login.json"
curl --fail-with-body --silent --show-error --max-time 60 \
    --header 'Content-Type: application/json' --data-binary @"$secrets/login.json" \
    "$origin/api/v1/auth/login" >"$secrets/connected-session.json" ||
    fail "sign-in on the connected instance failed: $(cat "$secrets/connected-session.json")"
(umask 077 && printf 'Authorization: Bearer %s\n' \
    "$(json_value "$secrets/connected-session.json" '["token"]')" >"$secrets/connected-session.header")
curl --fail-with-body --silent --show-error --max-time 60 \
    --header 'Content-Type: application/json' --header @"$secrets/connected-session.header" \
    --data "$token_request" "$origin/api/v1/admin/tokens" >"$secrets/connected-token.json" ||
    fail "the connected instance refused the API token: $(cat "$secrets/connected-token.json")"
# The CLI's documented token file, under the run's own HOME.
mkdir -p -m 0700 "$work/home/.config/depsilo"
(umask 077 && json_value "$secrets/connected-token.json" '["token"]' >"$work/home/.config/depsilo/token")

step "Prepare the fixture's dependency set on the connected instance"
record prepare.json "${depsilo[@]}" distribution prepare \
    --requirements "$fixture/requirements.txt" --image "$client_image" \
    --name "$set_name" --url "$origin" --json
expect "$procedure/prepare.json" \
    'doc["staged"] is True and doc["verification"]["content_status"] == "content_verified"' \
    "prepare did not stage a content-verified set"
set_id=$(json_value "$procedure/prepare.json" '["id"]')
record set.json "${depsilo[@]}" distribution inspect "$set_id" --url "$origin" --json
python3 -I - "$procedure/set.json" "$fixture/profile.json" <<'PY' || fail "the prepared set is not the fixture's closure; see $procedure/set.json"
import json
import re
import sys

manifest = json.load(open(sys.argv[1]))["manifest"]
profile = json.load(open(sys.argv[2]))
normalize = lambda name: re.sub(r"[-_.]+", "-", name).lower()
expected = {normalize(name): version for name, version in profile["packages"].items()}
objects = manifest["objects"]
actual = {normalize(item["package"]): item["version"] for item in objects}
target = manifest["target"]
problems = []
if actual != expected or len(objects) != len(expected) or any(item["kind"] != "wheel" for item in objects):
    problems.append(f"objects {sorted(actual.items())} differ from {sorted(expected.items())}")
for key, value in (("os", "linux"), ("architecture", "amd64"), ("python_version", profile["python_version"]),
                   ("pip_version", profile["pip_version"]), ("client_image", profile["client_image"])):
    if target.get(key) != value:
        problems.append(f"target {key} is {target.get(key)!r}, not {value!r}")
for problem in problems:
    print(problem, file=sys.stderr)
sys.exit(1 if problems else 0)
PY

step "Export the set as a signed transfer bundle"
bundle="$work/transfer/$set_name.depsilo-bundle.tar"
record export.json "${depsilo[@]}" distribution export "$set_id" \
    --out "$bundle" --url "$origin" --json
expect "$procedure/export.json" \
    'doc["set_id"] == arg[0] and doc["signer_key_id"] == arg[1] and doc["content_verified"] is True' \
    "export did not write a verified bundle of the set, signed by the generated key" "$set_id" "$key_id"

step "Stop the connected instance"
stop_server
# The target must not depend on it; nothing may answer there any more.
if curl --silent --max-time 2 --output /dev/null "$origin/health"; then
    fail "$origin still answers after the connected instance stopped"
fi

step "Start the candidate on the internal network $network"
cat >"$work/target-config.toml" <<EOF
# Isolated target of the offline delivery acceptance run.
[distribution]
enabled = true
trusted_transfer_keys = [$(toml_string "$public_key")]

[offline]
enabled = true
EOF
volume_used=true
docker volume create --label "$label" "$volume" >/dev/null
# docs/deployment.md#scripted-setup: copy config.toml into a new state volume
# before the first start, and create the administrator from an env file.
docker run --rm --interactive --pull=never --network none --name "depsilo-oa-seed-$run_id" \
    --volume "$volume:/root/.depsilo" --entrypoint sh "$image" \
    -c 'umask 077 && cat > /root/.depsilo/config.toml' <"$work/target-config.toml"
network_used=true
docker network create --internal --label "$label" "$network" >/dev/null
(umask 077 && python3 -I -c 'import secrets; print("Oa-" + secrets.token_hex(16))' >"$secrets/target-admin-password")
(umask 077 && printf 'DEPSILO_ADMIN_USERNAME=%s\nDEPSILO_ADMIN_PASSWORD=%s\n' \
    "$admin_user" "$(cat "$secrets/target-admin-password")" >"$secrets/target-admin.env")
start_target --env-file "$secrets/target-admin.env"
wait_target_ready

step "Create a read-write API token on the target"
# The target has no published port: sign in from inside the container, with
# the BusyBox wget of the image (docs/deployment.md#scripted-setup).
python3 -I -c 'import json, sys
print(json.dumps({"username": sys.argv[1], "password": open(sys.argv[2]).read().strip()}))' \
    "$admin_user" "$secrets/target-admin-password" >"$secrets/target-login.json"
docker exec --interactive "$target" wget -q -O - --header 'Content-Type: application/json' \
    --post-file /dev/stdin http://127.0.0.1:23333/api/v1/auth/login \
    <"$secrets/target-login.json" >"$secrets/target-session.json" ||
    fail "sign-in on the target failed"
(
    DEPSILO_OA_SESSION=$(json_value "$secrets/target-session.json" '["token"]')
    export DEPSILO_OA_SESSION
    exec docker exec --interactive -e DEPSILO_OA_SESSION "$target" sh -c \
        'exec wget -q -O - --header "Content-Type: application/json" --header "Authorization: Bearer $DEPSILO_OA_SESSION" --post-file /dev/stdin http://127.0.0.1:23333/api/v1/admin/tokens'
) <<<"$token_request" >"$secrets/target-token.json" || fail "the target refused the API token"
(umask 077 && json_value "$secrets/target-token.json" '["token"]' >"$secrets/target-token")

step "Import the bundle into the target with --activate"
container_bundle="/tmp/$set_name.depsilo-bundle.tar"
# Stream the bundle in as the service user: docker cp would keep the 0600
# mode of the export and leave the file unreadable to it.
docker exec --interactive "$target" sh -c 'umask 077 && cat > "$1"' copy-bundle "$container_bundle" <"$bundle"
record import.json target_cli distribution import --bundle "$container_bundle" --activate --json
docker exec "$target" rm -f "$container_bundle"
expect "$procedure/import.json" \
    'doc["activated"] is True and doc["set_id"] == arg[0] and doc["signer_key_id"] == arg[1]
and doc["verification"]["content_status"] == "content_verified"
and doc["set"]["provenance_status"] == "preparer_attested" and doc["set"]["serving"] is True' \
    "import did not activate the verified set with the exporter's attestation" "$set_id" "$key_id"

step "Recreate the target without the administrator variables"
remove_target target-first-start.log
start_target
wait_target_ready

step "Check that the target is ready, isolated and serving the set"
record target-health.json docker exec "$target" wget -q -O - http://127.0.0.1:23333/health
expect "$procedure/target-health.json" 'doc["status"] == "healthy" and doc["offline"] is True' \
    "the target is not healthy in isolated mode"
record target-active.json target_cli distribution active --json
expect "$procedure/target-active.json" \
    'any(item["name"] == arg[0] and item["set_id"] == arg[1] for item in doc["sets"])' \
    "the target does not serve the imported set after its restart" "$set_name" "$set_id"
record target-status.json docker exec "$target" depsilo status --json

step "Install the fixture from the target with testground/offline-pypi/run.py"
python3 testground/offline-pypi/run.py --target "$target" --network "$network" \
    --index-url "$index_url" --out "$evidence/install"

step "Check the target's access log for the deliveries from the set"
# Access-log rows are written in batches, every 5 seconds by default.
delivered=false
for _ in $(seq 1 30); do
    if target_api '/api/v1/admin/logs?page_size=200' >"$procedure/target-access-log.json" &&
        deliveries_recorded; then
        delivered=true
        break
    fi
    sleep 1
done
[[ "$delivered" == true ]] ||
    fail "the target's access log does not show every wheel delivered from the set; see $procedure/target-access-log.json"

outcome=passed
current_step=done
exit_guard_complete
