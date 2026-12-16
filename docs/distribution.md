# Dependency sets

Depsilo can retain a dependency set and verify its declared content,
independently of the ordinary package and compiler caches, carry it to another
instance as a signed full [transfer bundle](#transfer-bundles), and
[serve](#activate-and-serve) it to native pip on `/pypi/simple/`, including on
an [isolated network](#isolated-mode). This is the first part of
[offline delivery](specs/2026-10-26-python-offline-distribution.md).
[`prepare`](#prepare-from-a-requirements-file) builds a set from a
requirements file with native pip; Depsilo itself has no dependency resolver.
There is no incremental transfer or Admin UI for it yet. Manual disconnected
pip installs of the [fixture](../testground/offline-pypi/README.md) passed,
the second from a set built by `prepare`. Release qualification repeats the
whole procedure, from `prepare` on a connected instance to the disconnected
install from the official image
([automated acceptance](../testground/offline-pypi/README.md#automated-acceptance)).

The current draft format accepts PyPI wheels and wheel metadata for an explicit
Linux/amd64 Python target. For a hand-made set, the target and source URL are
operator declarations; Depsilo does not execute the image, fetch the URL, or
certify wheel compatibility.

## Enable retained storage

Add this table to the instance's `config.toml` and restart Depsilo:

```toml
[distribution]
enabled = true
```

In the official container image, `config.toml` is in the state volume; change
it as described under
[Editing config.toml in a container](deployment.md#editing-configtoml-in-a-container).

The store is then the directory `data/distribution` beside `config.toml`:
`~/.depsilo/data/distribution` for a binary installation, and
`/root/.depsilo/data/distribution`, inside the state volume, in the official
container image. It holds up to 20 GiB, and one object up to 1 GiB. To change
the limits, add them to the same table:

```toml
[distribution]
enabled = true
max_size_bytes = 53687091200     # 50 GiB
max_object_bytes = 2147483648    # 2 GiB
```

To keep the store elsewhere, for example on a larger disk, set `path` under
`[distribution.storage]` to a path that the user Depsilo runs as can create;
in a container, mount the disk there first. A relative path resolves against
the directory of `config.toml`. Use a dedicated directory outside the package
and compiler cache roots. Equal, nested, and overlapping roots are rejected,
including existing symlink aliases. Local directories and files use private
permissions. S3 uses the same storage fields as the package cache but requires
a bucket name different from both caches, even with different endpoints
(aliases may identify the same service). A prefix alone does not isolate
capacity or cache cleanup. See [config.example.toml](../config.example.toml).

Limits count retained storage, not estimated savings. A full store rejects new
bytes; it does not evict referenced content. Deleting a draft and reclaiming its
bytes are separate operations. Disabling the feature preserves existing data.
The default remains disabled; authenticated distribution requests then return
`503 DISTRIBUTION_DISABLED`.

Do not configure external lifecycle deletion on referenced S3 content. The quota
counts currently visible objects, not noncurrent versions or incomplete uploads;
use a bucket version/lifecycle policy that accounts for those separately.

## Prepare from a requirements file

On the connected instance, with Docker available on the machine that runs the
CLI:

```bash
depsilo distribution prepare --requirements requirements.txt --python 3.11 --name web --json
```

`prepare` pulls the official `python:3.11-slim` image for linux/amd64 (or the
image given with `--image`), pins it by its registry digest, and runs
`pip download --only-binary=:all:` inside it against this instance's
`/pypi/simple/`. Wheel tags and environment markers are therefore evaluated
for the target, not for the preparing machine, and every download goes
through the instance's cache and policy. pip resolves the transitive closure;
hashes in the file are enforced as usual. The container reports its exact
Python version, ABI tag and pip version, which become the manifest's target.
The CLI then stages and verifies the wheels and prints the set ID and the
`export` command to run next. Staging needs an administrator token with write
access ([Upload and verify](#upload-and-verify)) and dependency sets enabled;
`prepare` checks both with the instance before Docker runs, so a missing
token or a disabled instance fails at once rather than after the downloads.

- `--name` defaults to `python`, `--revision` to the current UTC time
  (`YYYYMMDD-HHMMSS`).
- `--out DIR` also keeps `manifest.json` and `objects/` in a new directory;
  `--no-stage` writes only that directory.
- The requirements file may name packages with versions, extras, markers and
  `--hash` options, and use `--pre`, `--require-hashes`, `--prefer-binary` or
  `--only-binary`. Index and link options, editable installs, local paths,
  direct URLs and nested `-r`/`-c` files are refused before Docker runs. A
  package without a wheel for the target fails the run with pip's message.
- A loopback instance URL such as `http://127.0.0.1:23333` works with a native
  Linux Docker engine on the same machine: the container then shares the host
  network. With Docker Desktop, OrbStack or a remote daemon (`DOCKER_HOST`
  other than a Unix socket), the container reaches the host as
  `host.docker.internal`; with a remote daemon, pass `--url` with an address
  that daemon's containers can reach.
- `--python` images come from Docker Hub, which networks in mainland China
  usually cannot reach without a registry mirror. Pass the same image from a
  registry or mirror that the Docker engine can reach, for example
  `--image <mirror-host>/library/python:3.11-slim`, or set `registry-mirrors`
  in the Docker daemon configuration. A Depsilo instance that serves Docker
  Hub works as such a registry: `--image <depsilo-host>:23333/library/python:3.11-slim`,
  with a plain-HTTP address listed under `insecure-registries` of the Docker
  daemon. `--image` must name a linux/amd64 image with Python and pip; the
  manifest records the image that ran, pinned by its digest. A failed pull
  prints this advice.

`prepare` does not install the set or check that it imports; the
[disconnected install fixture](../testground/offline-pypi/README.md) does.

## Prepare a draft by hand

Obtain wheels with a native package manager in your declared target environment.
Keep a private preparation directory with this structure:

```text
prepared/
  manifest.json
  objects/
    <lowercase SHA-256 of the first file>
    <lowercase SHA-256 of the next file>
```

Object files contain the original wheel or metadata bytes. Their filenames in
`objects/` are their actual SHA-256 digests. Symlinks and nonregular files are
rejected by the CLI. The manifest records each original filename separately.

`manifest.json` is strict JSON with these fields:

| Field | Meaning |
| --- | --- |
| `format` | `depsilo/dependency-set-draft/v1` |
| `name`, `revision` | Immutable logical identity; lowercase letters, digits, `.`, `_`, `-`; maximum 128 characters |
| `ecosystem` | `pypi` |
| `target` | `os: linux`, `architecture: amd64`, explicit `python_version`, `python_abi`, `pip_version`, and `client_image` pinned with `@sha256:` |
| `objects` | Nonempty array, maximum 4,096 entries |
| Each object | `sha256`, positive byte `size`, `kind` (`wheel` or `metadata`), original `filename`, `package`, `version` |
| Optional `source_url` | Operator-declared HTTPS URL without credentials, query, or fragment; never fetched by this workflow |

The manifest is limited to 1 MiB. Unknown fields, duplicate fields, duplicate
object digests, and duplicate filenames are rejected. Wheel filenames end in
`.whl`; metadata filenames end in `.whl.metadata`. This format is a preparation
record, not the signed [transfer-bundle](#transfer-bundles) format.

The set ID is the SHA-256 of the **exact manifest bytes**, including whitespace.
Reusing the same `name` and `revision` with changed bytes returns a conflict;
use a new revision when the declaration changes. Preserve the original manifest
when retrying. An object's digest can be shared across different sets.

## Upload and verify

Use a valid administrator credential through the existing CLI token mechanism:
`DEPSILO_TOKEN` or the protected `~/.config/depsilo/token` file. Set `DEPSILO_URL`
or pass `--url` for the intended instance. Keep credentials out of shell history
and checked-in files.

```bash
depsilo distribution stage --manifest prepared/manifest.json --objects prepared/objects --json
depsilo distribution list --json
depsilo distribution inspect <set-id> --json
depsilo distribution verify <set-id> --json
```

`stage` validates local file declarations, stages the manifest, streams every
object, and rechecks the complete set. The server validates the actual byte
length and SHA-256 before publishing content. Retry the same command after an
interruption: the declaration is idempotent, and valid existing objects are
reused. The current CLI retransmits them for input verification; this is not a
missing-object incremental transfer protocol.

Interpret the returned states separately:

| State | Meaning |
| --- | --- |
| `staged` | No complete-set verification has finished |
| `incomplete` | The last completed verification found missing or invalid content |
| `content_verified` | All declared objects matched length and SHA-256 at `checked_at` / `verified_at` |
| `provenance_status: operator_declared` | Source identity has not been independently authenticated |
| `install_validation: not_run` | No native installation or dependency-closure check has run |
| `serving` | Whether this revision is the active one of its name and served on `/pypi/simple/` |

`inspect` and `list` show the last completed check, not continuous storage health.
Run `verify` again after restoration or suspected corruption. Verification
reports `missing`, `size_mismatch`, or `hash_mismatch` for affected digests.
`stage` and `verify` return a nonzero CLI exit status if content is incomplete;
permission, transport, and storage errors also fail the command. Successful hash
verification alone does not prove provenance, safety, closure, or installation.

## Delete, reclaim, and recover

```bash
depsilo distribution delete <set-id>
depsilo distribution prune
```

Deletion removes the declaration and its references. `prune` explicitly removes
unreferenced owned content and abandoned local staging files; content referenced
by any remaining draft is retained. It can be retried after an interruption.
Neither action deletes package-cache or compiler-cache entries.

The catalog is in the instance SQLite database; object bytes are in the
dedicated directory/bucket. Back up both while writes are stopped. The
existing `depsilo backup` includes database metadata but **does not include these
retained object bytes**. Restore the matching content separately, then verify.

Process interruption is covered by atomic object publication and transactional
catalog updates. This does not promise filesystem durability across power loss.

## Activate and serve

```bash
depsilo distribution activate <set-id>
depsilo distribution active --json
depsilo distribution deactivate <name>
```

`activate` verifies every object again, then checks that the set can be served:
each `.whl.metadata` sidecar has its wheel in the set, each wheel filename
matches the declared package and version, and each wheel's core metadata is
readable. It reads `Requires-Python` from the sidecar, or from the wheel's
`.dist-info/METADATA` when there is none. A set that fails returns
`422 SET_NOT_SERVABLE` naming the file. One revision per name is active;
activating another revision of the same name replaces it in one transaction,
and activating the older one again rolls back. Deactivating keeps the revision
in the catalog. An active revision cannot be deleted.

Several names can be active at once. Two active sets may contain the same file
only with the same bytes; a different SHA-256 under one filename returns
`409 DISTRIBUTION_CONFLICT` naming the file and the set that already serves it.

### What clients see

Active sets are served on the ordinary PyPI route, so clients keep the index
URL Quick Start shows. The precedence is per project:

- A project in any active set is answered **only** from the active sets. Its
  index lists their wheels; a version that is not in a set is missing to the
  client and never fetched from an Upstream. This applies to every client of
  the instance.
- A project in no active set is proxied as usual on a connected instance and
  answered `404` in [isolated mode](#isolated-mode).

Project pages are PEP 503 HTML or PEP 691 JSON. Each wheel advertises its
SHA-256, `data-requires-python` and, with a sidecar, `data-core-metadata`
(PEP 658). They carry no `upload-time` or `yanked` state. File URLs have the
form `/pypi/files/_dist/<set-id>/<sha256>/<filename>`; after the set stops
being active an old URL answers `404 DISTRIBUTION_SET_INACTIVE`, and fetching
the project page again gives the current one.

Served bytes are checked against their length and SHA-256 while streaming. On
a mismatch the response ends before its last byte, so a client never receives
a complete corrupt file, and the server logs it; run `verify` to find the
damaged object. Missing content answers `500 DISTRIBUTION_CONTENT_INVALID`.
Access log rows record these deliveries as hits from
`distribution:<name>@<revision>`.

### Policy

An operator who activates a set vouches for its contents, so the minimum
release age does not apply to it. The known-malicious blocklist, snapshot-only
mode and package rules still apply, using this instance's own data, and refuse
as on other routes: the blocklist with `451 MALICIOUS_BLOCKED`, snapshot-only
mode with `451 SNAPSHOT_BLOCKED`, and a package-rule deny with
`403 PACKAGE_DENIED`.

### Isolated mode

```toml
[offline]
enabled = true
```

Set this on an instance without internet access and restart; in a container,
see [Editing config.toml in a container](deployment.md#editing-configtoml-in-a-container). It
requires `[distribution] enabled = true` and cannot be combined with
`[cascade] enabled = true`. In isolated mode:

- `/pypi/simple/` lists only the projects of the active sets; any other PyPI
  project or file answers `404`.
- Every other package route answers `503 OFFLINE_NO_UPSTREAM`, at the root
  and under `/p/<slug>/`, whether or not its ecosystem has Upstreams. So do
  the extra indexes and the Docker registry (`/v2/`), configured or not; the
  registry also in its own error format, with the code `UNAVAILABLE`.
- Upstream health checks, the blocklist and advisory sync, and proactive
  metadata updates do not start. Policy checks use the data last synced before
  the instance was isolated.
- `/health` and the Admin `GET /api/v1/admin/dashboard` report
  `"offline": true`, and the Admin Overview's status capsule names the mode
  after the service status (**Isolated mode**). `/api/v1/stats` reports
  `service.offline: true`, every Upstream with `has_observations: false`, and
  no extra indexes, so Quick Start offers no PyTorch index command;
  Upstreams do not count toward its service status. `depsilo status` shows
  the mode and lists the Upstreams as not checked, and `depsilo doctor`
  reports the mode in place of an Upstream check.
- `/api/v1/discover` reports `"offline": true` and lists PyPI alone, whatever
  Upstreams are configured. The agent prompt, and so the file that
  `depsilo init-agent` writes, the integration prompt and the MCP tools say
  that the instance serves only the projects of the active sets and tell an
  agent to configure no other package manager.

Nothing in this mode contacts an Upstream; an automated test asserts that no
request leaves the instance.

## Transfer bundles

A transfer bundle moves one content-verified set between instances. Export and
import are full transfers: every object is carried, and no baseline or
increment is negotiated. Import ends in the same `content_verified` /
`serving: false` state as a local `stage`, unless it is asked to activate the
set.

### Keys and trust

Transfer signing uses a dedicated Ed25519 key, separate from Admin login, JWT,
URL-signing, and SBOM compliance keys. Generate it on the exporting
(connected) instance, as the user Depsilo runs as, into the state directory
beside `config.toml`, so the private key never travels:

```bash
depsilo distribution keygen --out ~/.depsilo/transfer-signing-key.pem
```

In the official container image, generate it inside the container:

```bash
docker exec depsilo depsilo distribution keygen --out /root/.depsilo/transfer-signing-key.pem
```

The command refuses to replace an existing file, writes it with mode `0600`,
and prints the public key (`ed25519:<base64>`), its key ID (the SHA-256 of
the raw public key), and the lines for each instance's `config.toml`. Add
them to the `[distribution]` table, which also holds `enabled = true`, and
restart; in a container, see
[Editing config.toml in a container](deployment.md#editing-configtoml-in-a-container):

```toml
# Exporting (connected) instance, in the official container image
[distribution]
enabled = true
transfer_signing_key_file = "/root/.depsilo/transfer-signing-key.pem"

# Importing (isolated) instance
[distribution]
enabled = true
trusted_transfer_keys = ["ed25519:..."]
```

For a binary installation, `transfer_signing_key_file` is the absolute path
that the command printed, such as `/home/depsilo/.depsilo/transfer-signing-key.pem`;
`config.toml` does not expand `~`. A relative path resolves against the
directory of `config.toml`, so for a key generated beside it,
`transfer_signing_key_file = "transfer-signing-key.pem"` works in both
installations. `depsilo backup` does not include the key file: keep a private
copy of it with the backups.

Trust is restart-managed configuration. Startup fails on a malformed or
duplicate trusted key or an unreadable signing key. The key ID inside a bundle
only selects a configured key; it never makes a signer trusted. To revoke a
signer, remove its key and restart. Sets already imported keep the record of
the signer that was trusted at import time.

### Export

```bash
depsilo distribution export <set-id> --out python-v1.depsilo-bundle.tar --json
```

The set must be `content_verified`, and export needs a read-write
administrator API token, as `stage` does; a `readonly` token gets `403`.
The server signs a transfer manifest and
streams the bundle with an exact `Content-Length`, verifying each object's
length and SHA-256 again while reading. If content fails mid-stream, the body
ends short. The CLI writes to a private temporary file beside the destination,
checks the archive structure and every object hash, compares the received
length, and publishes the file only if all checks pass. It never replaces an
existing file. Where the destination filesystem lacks hard links, as on
exFAT/FAT32 removable media and many network shares, it publishes by rename
after rechecking that the destination is still absent. The server audits
`dist_export` when streaming begins, because signed material leaves with the
first bytes, and `dist_export_incomplete` if the stream fails. Its
`signature_verified: false` output is expected: only the importing instance
makes a trust decision.

The bundle is one file as large as the set. Before the CLI writes anything,
it compares the declared length with the free space at the destination, and
on Linux, macOS and Windows it refuses a FAT destination (FAT32; macOS calls
it `msdos`, Linux `vfat`) for a bundle of 4 GiB or more, which FAT cannot hold
in one file. Format removable media for large sets as exFAT, NTFS or ext4;
exFAT works on Linux, macOS and Windows alike. Such a refusal comes after the
server began the stream, so the audit shows `dist_export`, usually followed by
`dist_export_incomplete`. Where the platform cannot tell, a write that fails
removes the partial file and reports its cause.

### Import

```bash
depsilo distribution import --bundle python-v1.depsilo-bundle.tar --json
```

The importer authenticates the signature before reading any object, then
checks that `set.json` matches the signed set identity and declarations, and
that the declared size fits the current storage and object limits. Objects are
then streamed into storage through the same length and SHA-256 verification
as an upload. A failed import reports the set identity, object counts, and any
verification issues when they are known (the CLI prints them as `import`), and
is audited as `dist_import_failed`. The set remains `staged` or `incomplete`,
never becomes active, and is not attributed to the signer. Repeat the same
import to resume; objects already verified are reused by digest. Only after
every object arrived, the archive ended exactly, and stored content verified
does the set report `provenance_status: preparer_attested` and a `provenance`
record with the signer key ID. This attests what a trusted preparer declared; it is
not an upstream signature, a release timestamp, or install evidence.

`--activate` also [activates](#activate-and-serve) the set once the import
succeeded. If activation is refused, the command fails with the import result
and the reason; the imported set stays in the catalog, inactive.

```bash
depsilo distribution import --bundle python-v1.depsilo-bundle.tar --activate --json
```

In the official container image, run the command inside the container, as
for `keygen`; an isolated container often publishes no port. Copy the bundle
in through standard input, which writes it as the service user: a copy made
with `docker cp` keeps the `0600` mode of the export but belongs to another
user, and the import cannot open it. `docker exec -e DEPSILO_TOKEN` passes an
administrator API token from your shell's environment without putting it on a
command line:

```bash
docker exec -i depsilo sh -c 'umask 077 && cat > /tmp/python-v1.depsilo-bundle.tar' \
  < python-v1.depsilo-bundle.tar
read -rs DEPSILO_TOKEN && export DEPSILO_TOKEN    # paste the token
docker exec -e DEPSILO_TOKEN depsilo \
  depsilo distribution import --bundle /tmp/python-v1.depsilo-bundle.tar --activate --json
docker exec depsilo rm /tmp/python-v1.depsilo-bundle.tar
```

Create the token in Admin from a browser on the isolated network. Without
one, sign in and create it from inside the container with the image's BusyBox
`wget`. Keep the sign-in body in a file only you can read, for example
`login.json` with `{"username": "<admin-username>", "password": "<admin-password>"}`;
both requests read their bodies from standard input:

```bash
docker exec -i depsilo wget -q -O - --header 'Content-Type: application/json' \
  --post-file /dev/stdin http://127.0.0.1:23333/api/v1/auth/login < login.json
read -rs DEPSILO_SESSION && export DEPSILO_SESSION    # paste the "token" it printed
echo '{"name": "import", "permissions": "readwrite", "ttl_days": 1}' |
  docker exec -i -e DEPSILO_SESSION depsilo sh -c 'wget -q -O - \
    --header "Content-Type: application/json" \
    --header "Authorization: Bearer $DEPSILO_SESSION" \
    --post-file /dev/stdin http://127.0.0.1:23333/api/v1/admin/tokens'
```

The second answer's `token` is the API token for `DEPSILO_TOKEN` above; it
expires after a day.

### Format v1

A bundle is an uncompressed tar archive. Its members appear in this exact
order, as regular USTAR files:

| Member | Content |
| --- | --- |
| `transfer.json` | Signed transfer manifest, at most 64 KiB: `format` (`depsilo/transfer-bundle/v1`), `required_capabilities` (must be empty in v1), `kind` (`full`), `set_id`, `name`, `revision`, `set_manifest_size`, `object_count`, `total_bytes`, `created_at` |
| `transfer.sig` | Detached signature, at most 4 KiB: `format` (`depsilo/transfer-signature/v1`), `algorithm` (`ed25519`), `key_id`, base64 `signature` over the exact `transfer.json` bytes |
| `set.json` | The exact dependency-set manifest bytes; their SHA-256 is `set_id` |
| `objects/<sha256>` | One member per declared object, in manifest order, containing the original bytes |

The importer rejects unknown formats, required capabilities, or fields; any
reordered, missing, duplicate, or undeclared member; non-regular entries such
as links, devices, and directories; PAX extended records; size mismatches; a
missing end-of-archive marker; and anything other than zero padding after it.
Bundles never contain instance configuration, credentials, signing keys,
access tokens, or unrelated cache objects. A single object must be smaller
than 8 GiB, the USTAR member limit.

## Admin API

All routes are under `/api/v1/admin/distribution`. Reads other than the bundle
export use existing Admin read permissions; mutations and the bundle export,
which signs with the transfer signing key, require the `admin` role and write
capability: an administrator's session or `readwrite` API token. Anonymous access
is denied. Active sets are downloaded through the [PyPI route](#what-clients-see).

| Method and path | Action |
| --- | --- |
| `GET /sets?page=1&per_page=20` | Paginated summaries and storage usage |
| `GET /sets/:id` | Declaration and last verification status |
| `POST /sets` | Stage raw manifest JSON |
| `PUT /sets/:id/objects/:sha256` | Stream raw declared content, including chunked uploads |
| `POST /sets/:id/verify` | Re-read and verify every declared object |
| `DELETE /sets/:id` | Remove catalog references |
| `POST /prune` | Reclaim unreferenced owned bytes |
| `GET /sets/:id/bundle` | Stream a signed full transfer bundle (`admin` role and write capability) |
| `POST /import?activate=true` | Stream a transfer bundle as the request body (`application/x-tar`); `activate=true` also activates it |
| `POST /sets/:id/activate` | Verify and activate a set revision |
| `GET /active` | Active set revisions with their projects and file counts |
| `DELETE /active/:name` | Stop serving a set name |

The server records successful mutations in the existing audit stream. Request
bodies, credentials, and local storage paths are not included in these entries.
