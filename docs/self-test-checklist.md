# Self-test checklist

> A short, repeatable check to run before and after deploying Depsilo. The
> examples use the official `latest` image, port `23333` and one node with
> SQLite; in production, pin the image to a specific `X.Y.Z` version.

## 0. Before deploying

- [ ] Docker 20.10 or later: `docker --version`
- [ ] The port is free: `ss -tlnp | grep :23333` prints nothing
- [ ] Enough disk for the cache, the database, logs and cleanup headroom. By
      default the cache takes half of the free space on its disk (with less
      than 10 GB free, the smaller of 10 GB and 80% of the free space); see
      the [deployment guide](deployment.md)
- [ ] One node only: the database is SQLite. Artifacts can live locally or in
      S3, but S3 does not make the deployment a multi-instance or HA setup
- [ ] List the ecosystems your team really uses. Depsilo has 14 regular
      ecosystem routes plus the Docker OCI registry at `/v2/`: 15 install
      surfaces in all

## 1. First deployment

A configuration-free deployment needs only Depsilo's state root mounted as a
volume. The generated configuration, the SQLite database, the local cache and
all other state live in that volume.

```bash
docker run -d --name depsilo \
  -p 23333:23333 \
  -v depsilo-data:/root/.depsilo \
  --restart unless-stopped \
  ghcr.io/depsilo/depsilo:latest
```

- [ ] `curl -sf http://localhost:23333/health | jq .` reports healthy
- [ ] Package downloads already work from the built-in Upstreams: open
      `http://localhost:23333/` and follow the commands for one package
      manager
- [ ] `docker exec depsilo depsilo setup token` prints the setup token (the
      startup output in `docker logs depsilo` shows it too; until setup is
      complete it changes on every restart). Open
      `http://localhost:23333/admin`, enter the token and create the first
      administrator
- [ ] `/api/v1/discover` lists in `ecosystems` exactly the ecosystems this
      instance serves: 13 with the setup defaults, Hugging Face included, and
      14 once Helm has a chart repository; Docker OCI is served separately on
      `/v2/`. Quick Start marks the others as not enabled
- [ ] Sign in to `/admin` with the administrator you created; there is no
      default `admin/admin` password
- [ ] After a container restart, the configuration, database and cache are
      still there
- [ ] `depsilo doctor` reports no failure. Before setup it reports the missing
      administrator as information, not as a failure:

```bash
docker exec depsilo depsilo doctor --json \
  | jq '.checks[] | select(.level == "fail")'
```

## 2. Client smoke tests

For each ecosystem you use: configure the client, install once (miss),
install again from a clean client (hit), and check the Admin logs and cache.
Do not rely on a public hello-world package as your only regression check.

### PyPI

```bash
pip config set global.index-url http://localhost:23333/pypi/simple/
pip install --no-cache-dir requests
pip uninstall -y requests
pip install --no-cache-dir requests
```

- [ ] The access log shows a miss and then a hit
- [ ] The Cache page lists the wheel or sdist
- [ ] Do not add `extra-index-url` as an automatic fallback: pip considers
      every index, so it can go around Depsilo's 451 policy answers

### npm

```bash
npm config set registry http://localhost:23333/npm/
npm install --no-save lodash
```

- [ ] The Cache page lists the tarball
- [ ] The client reports no integrity mismatch
- [ ] A project with a lockfile, installed with an empty client cache, shows
      its tarball requests in the access log. An install without errors does
      not prove it went through Depsilo: when the access log has no such
      requests (the install went around Depsilo), or the install answers 404
      `NPM_UNSIGNED_TARBALL` (the access log records that 404), adjust the
      lockfile as [Node lockfiles](package-rules.md#node-lockfiles) describes
      and retry

### Go modules

```bash
GOPROXY=http://localhost:23333/go,direct \
  go mod download github.com/spf13/cobra@latest
```

- [ ] The Cache page lists `@v/*.zip`
- [ ] Keep `GOSUMDB` at its default; do not set it to `off`. Depsilo relays
      checksum database requests (`/go/sumdb/`) to its Go Upstreams and the
      go command verifies them itself; the access log shows `go/sumdb/`
      requests
- [ ] `curl -s -o /dev/null -w '%{http_code}\n' http://localhost:23333/go/sumdb/sum.golang.org/supported`
      returns 200 with the built-in Upstreams. 404 means that no Go Upstream
      mirrors the database, or none is reachable right now (check that first);
      the go command then contacts `sum.golang.org` directly
- [ ] `,direct` continues only after a 404 or 410 from the proxy; it is not a
      fallback for Depsilo being down. Do not change it to `|direct`, which
      would go around a 451

### Other ecosystems

Test cargo, maven, rubygems, composer, nuget, conda, cran, helm, huggingface,
apt, alpine and Docker with the commands Quick Start shows for this instance.
The Docker daemon's `registry-mirrors` must point at the service's root URL;
the client requests `/v2/` itself, so do not append `/docker/`.

An ecosystem this instance does not serve answers `404 ECOSYSTEM_NOT_SERVED`
and Quick Start marks it as not enabled. The setup defaults serve neither Helm
nor Docker: give Helm a chart repository in setup or in `config.toml`, and
serve Docker by selecting **Enable Docker Hub** in Docker's **Verify the first
request** step of Quick Start (signed in as an administrator) or adding a
registry to `config.toml`.

## 3. Functional checks

- [ ] The dashboard's hit rate and traffic figures follow the requests of
      section 2
- [ ] Trend granularity: 1h/24h/7d/30d return about 360/288/336/360 points;
      under steady requests the 1h chart updates within 5 seconds, and phones
      show no horizontal overflow
- [ ] Upstream selection follows the order the
      [deployment guide](deployment.md) describes. When a health check or a
      request marks the selected Upstream unhealthy, **later requests** go to
      the next one
- [ ] After an Upstream is added, changed or deleted in Admin, the next proxy
      request uses the new pool at once, without a restart
- [ ] After deleting an ordinary Upstream and restarting, an ecosystem that
      was already seeded is not filled again from `config.toml`
- [ ] Deleting the last Upstream of an active ecosystem returns
      `409 LAST_UPSTREAM`
- [ ] Changing `server.log_level` in Settings lists the field under
      `applied_now`, and the new log level takes effect without a restart
- [ ] Changing a cache or authentication field in Settings lists it under
      `restart_required`; the page shows `pending_restart` until a restart
      clears it
- [ ] After overriding the log level with `DEPSILO_SERVER_LOG_LEVEL` and
      saving, the file is still updated, and the response and page list the
      field under `blocked_by_override` with the exact variable name
- [ ] Comparing `config.toml` before and after a Settings save shows that
      comments, blank lines, key order and the file mode of untouched lines
      are kept
- [ ] With the configuration file or its directory read-only, a save returns
      `409 CONFIG_READ_ONLY`, and the running log level and the page draft
      stay as they were
- [ ] MCP initialize works:

```bash
curl -sf -X POST http://localhost:23333/mcp \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${DEPSILO_READ_TOKEN:?set a readonly API token}" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | jq .
```

## 4. Load and edge cases

- [ ] Two clients requesting the same uncached artifact at once cause one
      Upstream download; both receive the complete file, and the cache holds
      one copy
- [ ] Downloading an artifact of 1 GB or more does not grow memory with the
      file size
- [ ] With the LRU threshold lowered for the test, cache usage above it is
      cleaned up in the background
- [ ] After a client disconnects mid-download, no temporary files are left
      behind and SQLite still opens normally

## 5. Prometheus and webhooks

Every ecosystem's requests count toward the first two metric families, with
the ecosystem name as `adapter_type` (for example `npm`, `go`, `docker`);
requests that reach an Upstream also count toward the third. The two cache
gauges come from the cache inventory, refreshed at start and then every
minute.

- `depsilo_requests_total{adapter_type="...",hit="true|false"}`
- `depsilo_request_duration_seconds_bucket{adapter_type="...",...}`
- `depsilo_upstream_requests_total{upstream="...",success="true|false"}`
- `depsilo_cache_size_bytes`
- `depsilo_cache_files_total`

Alert on these real metrics; `cache_hits_total`, `upstream_latency_seconds`
and `storage_size_bytes` do not exist.

- [ ] Prometheus can scrape `/metrics`
- [ ] After a miss and a hit in one ecosystem of section 2, that
      ecosystem's series appear, for example `adapter_type="npm"`
- [ ] Within about a minute of the first cached artifact,
      `depsilo_cache_files_total` and `depsilo_cache_size_bytes` are no
      longer 0
- [ ] Configure a webhook in Admin and trigger a quarantine or malware block
      in a test environment; blocks are pushed, while approve, revoke and
      override only write audit events

## 6. Backup and restore drill

A CLI backup contains **only `config.toml` and the SQLite database**, not the
local or S3 cache objects. Restoring the cache metadata in the database does
not restore artifact bytes; back the cache up separately or let it fill
again from the Upstreams. A backup (format v2) takes a consistent snapshot
online with SQLite `VACUUM INTO`, including committed transactions still in
the WAL, and its manifest records the format version, file sizes and SHA-256
digests. The server does not have to stop for a backup. Restore accepts only
a verified v2 archive whose database this binary can run.

Restore runs from a durable journal: when the process exits in the middle of
the switch, the next server start or restore completes it to either the whole
old state or the whole new state. On Unix, the database directory must be
owned by the Depsilo service account and not writable by group or others
(`0750` or `0700`); on a shared volume, `chown` and `chmod` it before the
start, or the service refuses to start to protect its run lock.

```bash
mkdir -p backups
docker exec depsilo depsilo backup --out /tmp/depsilo-backup.tar.gz
docker cp depsilo:/tmp/depsilo-backup.tar.gz backups/depsilo-backup.tar.gz
docker exec depsilo rm /tmp/depsilo-backup.tar.gz
tar -tzf backups/depsilo-backup.tar.gz
```

- [ ] The archive holds only the manifest, the configuration and the
      database; it does not claim to contain the cache
- [ ] `manifest.json` names `depsilo-backup` v2, with a SHA-256 for both
      state files
- [ ] A backup completes while the server runs, and an isolated copy of the
      database shows data committed before the backup
- [ ] Rehearse the restore in a separate directory; never delete the
      production volume `depsilo-data`

The disposable container below does not start a server, which satisfies the
rule that the service must be stopped during a restore:

```bash
restore_dir="$(mktemp -d "${TMPDIR:-/tmp}/depsilo-restore-drill.XXXXXX")"
mkdir -p "$restore_dir/data"
tar -xOf backups/depsilo-backup.tar.gz config.toml > "$restore_dir/config.toml"
cp backups/depsilo-backup.tar.gz "$restore_dir/"

docker run --rm \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp/depsilo-home \
  -e DEPSILO_CONFIG=/state/config.toml \
  -v "$restore_dir:/state" \
  ghcr.io/depsilo/depsilo:latest \
  restore /state/depsilo-backup.tar.gz \
    --config-target /state/config.toml \
    --database-target /state/data/depsilo.db

test -s "$restore_dir/config.toml"
test -s "$restore_dir/data/depsilo.db"
printf 'restore drill retained for inspection: %s\n' "$restore_dir"
```

- [ ] Stop Depsilo before a real restore; while the run lock is held, restore
      refuses to overwrite the database
- [ ] The database directory is `0750` or stricter and owned by the Depsilo
      service account
- [ ] When a checksum, TOML, SQLite integrity or schema check fails, the
      existing state stays unchanged
- [ ] Interrupt one restore in a test environment and confirm that the next
      start completes it or rolls it back safely
- [ ] After a restore, `config.toml` and the database are `0600`, and the old
      state is kept as `*.pre-restore-*.bak`
- [ ] After a restore, check users, Upstreams, rules and audit data
- [ ] Verify the cache object backup separately, or accept that first
      installs fetch from the Upstreams again

## 7. Steady state

Watch for at least a week:

- [ ] `depsilo doctor` keeps reporting no failure
- [ ] No panic or fatal entries: `docker logs depsilo 2>&1 | grep -iE 'panic|fatal'`
- [ ] Memory does not grow steadily
- [ ] Disk usage settles near the LRU threshold
- [ ] The hit rate matches how often your team repeats dependencies; do not
      use one percentage as a release gate
- [ ] Review administrator accounts and passwords, the JWT secret, HTTPS and
      the network boundary of Admin regularly

## Report a problem

Use an [issue form](https://github.com/depsilo/depsilo/issues/new/choose) and
include:

1. `docker exec depsilo depsilo doctor --json`
2. `docker logs depsilo --tail 200`
3. The Depsilo image tag and how it is deployed
4. Steps to reproduce, and the ecosystem involved

Ask questions in [GitHub Discussions](https://github.com/depsilo/depsilo/discussions).
