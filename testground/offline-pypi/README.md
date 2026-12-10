# Python offline acceptance fixture

This is a native-client acceptance tool for
[offline delivery](../../docs/distribution.md). It does not prepare, import or
activate a dependency set: it accepts an already prepared target and never
creates, reconfigures, disconnects, or deletes that target. The
[automated acceptance](#automated-acceptance) does those steps around it.

The fixed profile is Linux/amd64, CPython 3.11.15 and pip 24.0 from the immutable
image in `profile.json`. The image digest is shared with `docker-pypi/Dockerfile`;
the Python and pip versions were checked inside that amd64 image. The historical
package versions are test inputs, not production recommendations.

`requirements.in` declares roots. `requirements.txt` pins the complete wheel
closure and SHA-256 hashes: Requests with its SOCKS extra, a native MarkupSafe
wheel, a Python-version marker, and a Windows-only dependency that must remain
absent on Linux. Requests hashes reuse the repository benchmark; the additional
hashes come from the corresponding PyPI release JSON records.

## Automated acceptance

`make test-offline-acceptance` runs the offline delivery gate of the
[release checklist](../../RELEASE_CHECKLIST.md) end to end on one Docker host,
through `scripts/offline-acceptance.sh`:

1. It builds the candidate, the official image from the repository's
   `Dockerfile`, and `bin/depsilo` for a connected instance.
2. The connected instance runs from a new state directory on a loopback port,
   with `[distribution] enabled = true`, a key from
   `depsilo distribution keygen` and an administrator with a read-write API
   token. `depsilo distribution prepare` resolves this fixture's
   `requirements.txt` in the client image of `profile.json`, and
   `depsilo distribution export` writes the bundle. The instance then stops.
3. The candidate starts with a new state volume, alone on a network made with
   `docker network create --internal`, with `[offline] enabled = true` and
   the exporter's public key in `trusted_transfer_keys`. Inside the container,
   `depsilo distribution import --activate` imports the bundle. The container
   is then recreated, and `/health`, `depsilo distribution active` and
   `depsilo status` must show the set served in isolated mode.
4. `run.py` runs as shown under [Run](#run), and the target's access log must
   show each wheel delivered from the set.

It needs a local Docker engine with `docker image inspect --platform`, Go,
Python 3.9+, curl and git, and network access for the image build and the
connected instance's PyPI Upstreams. Each `depsilo` command runs with an empty
environment apart from a private `HOME`, the run's `config.toml` and the
address of the connected instance, so it reads neither `~/.depsilo` nor
another instance's token.

| Variable | Default | Meaning |
| --- | --- | --- |
| `OFFLINE_ACCEPTANCE_OUT` | `/tmp/depsilo-offline-evidence-<UTC time>` | New output directory, kept |
| `OFFLINE_ACCEPTANCE_PORT` | the first free port of 24840–24849 | Loopback port of the connected instance |
| `OFFLINE_ACCEPTANCE_WORK` | a new directory under `$TMPDIR` | State of both instances, deleted at the end |
| `OFFLINE_ACCEPTANCE_BINARY` | `bin/depsilo` | Binary of the connected instance |

The output directory holds:

- `evidence/acceptance.json`: the outcome and the step that failed, the
  commit, the candidate image ID, the set ID, the signer key ID, and the
  target's container and network names.
- `evidence/procedure/`: the JSON output of each `depsilo` command and check.
- `evidence/install/`: the report of `run.py`.
- `logs/`: the image build, the connected instance, and the target before
  and after it was recreated.

At the end, after a failure or an interruption too, the run removes the
containers, network, volume and image it created, and its scratch directory.
Their names start with `depsilo-oa-`, and they carry the label
`depsilo.offline-acceptance`; after a run that was killed, list what is left
with `docker ps -a`, `docker network ls`, `docker volume ls` and
`docker image ls`, each with `--filter label=depsilo.offline-acceptance`.
`depsilo distribution prepare` and `run.py` remove their own containers.

Release qualification runs the same target: the `Offline delivery acceptance`
job of `.github/workflows/real-client-e2e.yml` runs it on `ubuntu-latest`, a
native Linux host, and the release workflow refuses a tag without that job. It
uploads `evidence/` as the artifact `offline-acceptance-evidence` and `logs/`
as `offline-acceptance-server-logs`, and GitHub keeps both for 90 days. With
Docker Desktop or OrbStack on macOS the run works as well, but the preparation
container reaches the connected instance through `host.docker.internal`, and
on Apple silicon the `linux/amd64` client runs emulated: such a run rehearses
the gate and does not replace the Linux one.

## Run

Acquire the client image before entering an isolated environment, or transfer it
through the environment's approved image-loading process:

```bash
docker pull --platform linux/amd64 \
  python:3.11-slim@sha256:db3ff2e1800a8581e2c48a27c3995339d47bdf046da21c7627accd3d51053a93
```

Prepare a dedicated target container with all fixture dependencies, connected
only to a Docker bridge created with `docker network create --internal`. No
other containers may be attached when the runner starts. The target's local
index must advertise only artifact URLs on the same origin. An imported and
activated dependency set on an instance in
[isolated mode](../../docs/distribution.md#isolated-mode) supplies that index;
warming an ordinary proxy cache does not prove durable offline delivery.

```bash
python3 testground/offline-pypi/run.py \
  --target depsilo-offline-target --network depsilo-offline \
  --index-url http://depsilo-offline-target:23333/pypi/simple/ \
  --out /tmp/depsilo-offline-evidence-001
```

Host requirements: Python 3.9+ and Docker with `image inspect --platform`
support. The output directory must be new. The URL must name the target's
network alias/IP; credentials, query strings and fragments are rejected.
HTTP is permitted only for this explicitly selected local fixture target.

The runner checks target isolation before and after installation, probes TCP
egress from the target's network namespace, then creates a clean client with a
fresh virtual environment, no pip configuration, no client cache or proxies,
and hash-required wheel-only installation. It verifies the exact package set,
artifact origin, imports (including native code), markers and `pip check`.
The client also probes TCP egress. It records image identities, input hashes,
native pip evidence and logs in the output directory and removes only its own
temporary containers.

An internal Docker network plus failed probes is a test topology, not a security
certification against a hostile host or an administrator changing routing.
Do not attach gateway/proxy sidecars. The fixture does not establish that the
application never *attempted* egress, that imported provenance is trustworthy,
or that retention/import recovery works: the specification requires separate
server tests and request-log evidence for those claims. A successful run proves
only this pinned installation through the supplied target while disconnected.

## Offline guard tests

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s testground/offline-pypi -p 'test_*.py'
```

These tests exercise rejection of external/shared networks, unsafe target
addresses, missing dependencies and non-target artifacts without Docker or
internet access. They do not replace the native-client run.
