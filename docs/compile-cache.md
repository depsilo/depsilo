# Compiler cache (ccache and sccache)

Depsilo can serve a shared compiler cache to build machines: ccache through
its HTTP remote storage and sccache through its official WebDAV backend. The
compiler cache keeps its own capacity ledger, object directory (or S3 bucket)
and machine credentials, apart from the package cache. Once it is enabled, the
Operator uses the Admin page **Compile cache** to see its state, create and
revoke credentials, and run an LRU cleanup by hand.

Use ccache 4.7 or later and sccache v0.15.0 or later. ccache's 33-character
keys (4.7–4.12) and 40-character keys (4.13 and later) are supported, with the
default `subdirs` layout and the `flat` layout; the Bazel layout is not.
sccache's 64-character keys live in a separate protocol space: the two clients
share credentials, namespaces, capacity and LRU, but never hit each other's
entries.

The sccache endpoint implements only the narrow WebDAV subset the official
client needs: its startup probe, `GET`, `PUT`, `PROPFIND` with `Depth: 0`, and
`MKCOL`. It is not a general WebDAV file service, and not the `sccache-dist`
scheduler or build server for remote execution. `[compile_cache.storage]
type = "s3"` only selects Depsilo's internal storage adapter: it does not
turn Depsilo into an S3-compatible endpoint, and clients cannot reach that
bucket around Depsilo.

## Enable it

Add a `[compile_cache]` table to `config.toml` and restart Depsilo. In the
official container, follow
[Editing config.toml in a container](deployment.md#editing-configtoml-in-a-container).

```toml
[compile_cache]
enabled = true
public_url = "http://127.0.0.1:23333"
```

That is all a first run needs: the store defaults to `data/compile-cache`
beside `config.toml`. These are the other settings, with their defaults:

```toml
[compile_cache]
allow_insecure_http = false
max_size_gb = 20
max_entries = 500000
max_entry_size_mb = 512
namespace_max_size_gb = 20
namespace_max_entries = 250000
max_concurrent_uploads = 8
max_queued_uploads = 32
upload_timeout = "15m"
max_concurrent_downloads = 64
download_timeout = "15m"
max_inflight_upload_size_mb = 1024
lru_threshold = 90

[compile_cache.storage]
type = "local"   # or "s3" with its own bucket
```

`public_url` is the external origin clients use. For remote clients, set the
`https://` address of Depsilo, for example `https://depsilo.example.com`. It
comes from [certificate files](deployment.md#https-from-certificate-files) or
a TLS reverse proxy. The setting only validates requests and produces client
configuration; it does not turn HTTPS on.
Behind a reverse proxy, expose the backend port only to the proxy, loopback or
a trusted network. Combine a remote `http://` address with
`allow_insecure_http = true` only on a trusted LAN or VPN; otherwise bearer
tokens and build outputs can be stolen or altered on the way.

Local storage uses 0700 directories and 0600 files. On S3, use a bucket of
its own, separate from the package cache; turn versioning off or add a
lifecycle rule that removes old versions. Beyond the logical capacity, keep
`max_inflight_upload_size_mb` of disk or object storage free for uploads
being staged.

After the restart, open `/admin/compile-cache`. Creating a credential returns
a one-time token together with ccache and sccache client configuration; the
full token is not shown again once the dialog is closed.

## Connect ccache

Put the complete value from the Admin page in the environment:

```bash
export CCACHE_REMOTE_STORAGE='http://127.0.0.1:23333/ccache/v1/linux-ci|bearer-token=depsilo_cc_...'
ccache --zero-stats
ccache gcc -c hello.c -o hello.o
ccache --show-stats
```

The pipe attribute syntax works with both ccache 4.9.x and 4.13 and later.
Do not add `layout=bazel`.

ccache looks in its local cache first and then in remote storage. To make a
short-lived CI node use only Depsilo, also set `CCACHE_REMOTE_ONLY=true`. The
configuration generated for a `readonly` credential adds `read-only=true`, so
a cache miss does not attempt an upload the credential may not make.

ccache's built-in HTTP backend speaks `http://` only. When `public_url` is
`https://`, ccache 4.13 and later needs the official
[`ccache-storage-http-go`](https://github.com/ccache/ccache-storage-http-go)
helper (or another supported storage helper); the Admin page then writes the
`@bearer-token` attribute that helper expects. See the
[ccache remote storage manual](https://ccache.dev/manual/4.13.6.html#_remote_storage_backends).
Older clients that cannot use a helper should be upgraded, or use explicitly
allowed HTTP inside a trusted network or VPN only.

## Connect sccache v0.15

sccache uses its native WebDAV backend and needs no helper for HTTP or HTTPS.
The configuration format of the stable v0.15.0 release is:

```toml
[cache.webdav]
endpoint = "https://depsilo.example.com/sccache/v1/linux-ci"
token = "depsilo_cc_..."
```

The equivalent environment variables:

```bash
export SCCACHE_WEBDAV_ENDPOINT='https://depsilo.example.com/sccache/v1/linux-ci'
export SCCACHE_WEBDAV_TOKEN='depsilo_cc_...'
sccache --zero-stats
sccache gcc -c hello.c -o hello.o
sccache --show-stats
```

Leave `rw_mode` and `SCCACHE_WEBDAV_RW_MODE` out of configuration for the
stable v0.15.0 release: that option reached upstream `main` after v0.15.0 was
released. v0.15.0 decides whether the backend is writable with a
`.sccache_check` write probe; Depsilo refuses that write for a `readonly`
credential, and the client then uses the backend as read-only.

## Real-client regression test

The repository has a separate opt-in target that is not part of the default
unit or integration tests. Start Depsilo with the compiler cache enabled,
create a `readwrite` build credential for one namespace in Admin, then run:

```bash
export COMPILER_CACHE_ENDPOINT='http://127.0.0.1:23333/ccache/v1/linux-ci'
bash -c '
  read -rsp "Compile-cache token: " COMPILER_CACHE_TOKEN
  printf "\n"
  export COMPILER_CACHE_TOKEN
  make test-compiler-cache
'
```

Bash reads the hidden input explicitly, so the commands behave the same from
zsh, Bash or another parent shell. The token lives only in the environment of
that short-lived child process; it never reaches the shell history or a
client's argv.

The `/sccache/v1/linux-ci` endpoint can be passed instead; the script derives
the other protocol's address. It needs ccache 4.7 or later, the official
sccache v0.15.0 or later, and GCC or Clang; an HTTPS endpoint needs ccache
4.13 or later. The script checks the client versions and fails with a hint
when a tool is missing or too old, instead of skipping. For each client it
runs one unique compile miss with a remote write, clears that client's local
state, compiles again, and confirms the remote hit from the client's
statistics. The sccache test uses the `disk,webdav` multi-level chain v0.15
supports and deletes its isolated disk level and restarts the daemon before
the second compile, so the hit can only come from Depsilo. The test leaves a
few entries in the namespace for LRU to reclaim.

## Credentials and trust boundaries

- Give `readwrite` only to trusted CI and build machines, which read and
  write.
- `readonly` suits developer machines that only consume the team's cache; on
  a miss it cannot fill the remote cache.
- Each credential is bound to one namespace and is valid for 90 days by
  default (the Admin page creates 30-day credentials by default).
- Compiler-cache credentials are separate from Admin API tokens; a leaked
  build token grants no administration.
- A ccache or sccache key is a digest of the client's inputs, not a content
  address Depsilo computes over the response body. A machine with write
  access can poison its namespace, so never give a `readwrite` token to an
  untrusted device.

Revocation is soft and keeps who created and who revoked the credential and
when; later authentication fails at once. An upload that has already
authenticated is not cut off by the revocation, but `upload_timeout` still
bounds it. When an object cannot be deleted, the deletion goes to a durable
retry queue and is finished in the background.

## Capacity and deployment limits

Depsilo enforces global byte and entry limits as well as per-namespace byte
and entry limits, evicting least recently used entries when one is exceeded.
Concurrent uploads and staged upload bytes are limited separately, and an
incomplete upload never triggers eviction.

The upload queue is bounded: when it is full, Depsilo answers a retryable
503 at once instead of holding connections. Concurrent downloads and the
transfer time of uploads and downloads are limited too, so a slow client
releases its file or S3 response body when its time runs out. At startup,
uncommitted object generations are removed and the global and per-namespace
quotas are reconciled with the current configuration, so lowering a size or
entry limit evicts old entries automatically. The compiler cache is a
single-instance implementation: key locks, upload budgets and capacity
reservations live in the process. Never let several Depsilo instances share
one compiler-cache database, directory or S3 bucket; replicas would first
need distributed leases, locks and an atomic capacity ledger.

Prometheus metrics:

- `depsilo_compile_cache_requests_total`
- `depsilo_compile_cache_bytes_total`
- `depsilo_compile_cache_operation_duration_seconds`
- `depsilo_compile_cache_size_bytes`
- `depsilo_compile_cache_entries`
- `depsilo_compile_cache_evictions_total`
