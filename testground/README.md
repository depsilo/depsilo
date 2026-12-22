# testground — real-client end-to-end tests

This directory holds the Docker fixtures of real package managers. Each
`docker-<ecosystem>/Dockerfile` takes the service address as
`ARG DEPSILO_URL` and runs that ecosystem's official client against Depsilo.

These tests reach real upstreams, so they need Docker and a network. The
service runs from a copy of `config.example.toml`, which serves the built-in
Upstreams of every ecosystem that has them, plus the chart repository in
`docker-helm/upstream.toml`, because Helm has none. Its state stays under
`.test-e2e-state/`, apart from the local development configuration. The tests
are not part of the offline `make verify`.

Upstreams with the same priority form a group that serves from the member its
probes measure fastest, so the clients start only after
`scripts/wait-upstreams-observed.sh` has seen every Upstream probed, for at
most 60 seconds. A run outside mainland China therefore exercises the official
sources, and a run inside it the mirrors: before a release, run the suite from
both networks.

## Run every package manager

```bash
make test-e2e
```

This starts a local Depsilo and checks the 14 fixtures in turn: PyPI (pip, uv,
Poetry, Pipenv and PDM), APT (Ubuntu, and Debian with `debian-security`), npm, Go, Cargo,
Maven, RubyGems,
Composer, NuGet, Conda, CRAN, Alpine, Helm and Hugging Face (anonymously, and
again with a token Hugging Face would refuse).

The full real-client run happens only in the scheduled or manual GitHub
Actions workflow, not in ordinary push and pull-request checks; the same
`make test-e2e` reproduces it locally.

## Run one ecosystem

While working on one adapter, run its own target first:

```bash
make test-docker-pypi
make test-docker-npm
make test-docker-apt
```

Every ordinary fixture follows the same pattern:

```bash
docker build \
  --build-arg DEPSILO_URL=http://host.docker.internal:23333 \
  --add-host=host.docker.internal:host-gateway \
  testground/docker-<ecosystem>
```

`DEPSILO_URL` and `DOCKER_HOST_ALIAS` override the default address.

## The npm fixture: npm, pnpm, Yarn and Bun

`make test-docker-npm` runs five real clients in one image, one after
another: the npm that ships with the Node image, and pnpm 12, Yarn 1, Yarn 4
and Bun, installed through Depsilo's npm route. The exact versions are pinned
in `docker-npm/Dockerfile`. Installing those clients itself covers scoped
packages and platform-specific optional dependencies.

| Client | Setting it reads | Fresh install | Install from the lockfile |
| --- | --- | --- | --- |
| npm | `registry=` in `.npmrc` | `npm install` | `npm ci` |
| pnpm 12 | `registry=` in `.npmrc` | `pnpm add` | `pnpm install --frozen-lockfile`, with `trustLockfile: true` in `pnpm-workspace.yaml` |
| Yarn 1 | `registry` in `.yarnrc` | `yarn add` | `yarn install --frozen-lockfile` |
| Yarn 4 | `npmRegistryServer` in `.yarnrc.yml`, plus `unsafeHttpWhitelist` with the host name only, without the port | `yarn add` | `yarn install --immutable` |
| Bun | `[install] registry` in `bunfig.toml` | `bun add` | `bun install --frozen-lockfile` |

Every step starts from an empty client cache, and the install from the
lockfile uses the lockfile the same client wrote during its fresh install.
After the fresh install, the test checks that the lockfile records artifact
URLs that Depsilo signed: a client whose setting did not take effect installs
from the public registry without any error, and only its lockfile shows it.
pnpm 11 and later need `trustLockfile`, because every metadata response from
Depsilo carries newly signed URLs; without it the install fails with
`ERR_PNPM_TARBALL_URL_MISMATCH`.

npm also covers a project with an existing lockfile:
`docker-npm/existing-lockfile/package-lock.json` records
`https://registry.npmjs.org` URLs. `npm ci` on it must fail, a direct request
for the artifact path npm reports must get 404 with the code
`NPM_UNSIGNED_TARBALL`, and after the lockfile is rewritten with
`npm install --package-lock-only --omit-lockfile-registry-resolved`,
`npm ci` must succeed.

Each successful step prints one line naming the client, its version and what
was checked; a failed check prints a line starting with `FAILED:`.

## The PyPI fixture: pip, uv, Poetry, Pipenv and PDM

`make test-docker-pypi` runs five real clients, each configured the way
Quick Start shows it: pip with the index URL and trusted host, then uv 0.13.10,
Poetry 2.5.2, Pipenv 2026.12.1 and PDM 2.29.7, which are installed through
Depsilo themselves.

| Client | Setting it reads | Checked |
| --- | --- | --- |
| pip | `--index-url` with `--trusted-host` | install |
| uv | `UV_DEFAULT_INDEX`, and `[[tool.uv.index]]` in `pyproject.toml` | `uv pip install`; `uv add`, then `uv sync --frozen` into a new environment |
| Poetry | `poetry source add --priority=primary` | `poetry add`, then `poetry install` into a new environment |
| Pipenv | `[[source]]` in `Pipfile` | `pipenv lock`, then `pipenv sync` |
| PDM | `pdm config pypi.url` with `pdm config pypi.verify_ssl false` | `pdm add`, then `pdm sync` into a new environment |

Every step runs with the proxy variables naming a closed port and `NO_PROXY`
naming only Depsilo (`docker-pypi/lib.sh`), so a client that tries any other
host fails instead of quietly installing from PyPI. Every install starts from
an empty client cache, and the lockfiles are checked as well: `uv.lock` must
name Depsilo as its registry and no public file URL, every locked Poetry
package must come from the `depsilo` source, and `Pipfile.lock` must name
Depsilo as its only source.

## The Docker registry (run separately)

The Docker registry check runs a real `docker pull` inside a container, so it
uses Docker-in-Docker with `--privileged` and is not part of the 14-ecosystem
run:

```bash
make test-docker-docker
```

The target pulls an unprefixed Docker Hub image with two independent dind
clients whose image caches start empty, and checks Depsilo's request count and
the second client's cache hits; the test fails when an image client falls back
to Docker Hub without reaching Depsilo. A third run then pulls an image that
names the Depsilo host. It needs `jq`, `curl` and privileged
Docker on the machine. When DNS resolves Docker Hub to a reserved or private
address other than a fake-IP one, Depsilo's egress check refuses the request
and Docker may fall back to a direct connection: use public DNS rather than
turning the egress check off. When local proxy software runs in TUN/fake-IP
mode (answers in `198.18.0.0/15`, and `2001:2::/48` with IPv6 fake-IP), the
test service connects to those fake-IP addresses itself, as
`[egress] allow_fake_ip` does by default, and the proxy software's TUN takes
the connections over. Without TUN mode, set `DEPSILO_EGRESS_UPSTREAM_PROXY`
in `make`'s environment to the proxy software's HTTP port, for example
`DEPSILO_EGRESS_UPSTREAM_PROXY=http://127.0.0.1:7890 make test-docker-docker`:
the test service reads the repository's `config.example.toml` and takes the
variable from that environment, so a registry without its own proxy sends
hosts with public and fake-IP answers through that proxy (hosts that resolve
to private addresses are still dialed directly), and the proxy resolves
fake-IP names. An IPv6 fake-IP range in unique-local space, such as
`fdfe:dcba:9876::/48`, `fd00:6152::/32` or `fc00::/18`, is refused with TUN
and through the proxy alike: change the proxy software's IPv6 fake-IP range to
`2001:2::/48`, or turn IPv6 fake-IP off.

## The compiler-cache fixture

`compiler-cache/hello.c` is used by the separate ccache and sccache
compatibility test. That test needs a running service, a build credential and
the official clients installed on the machine:

```bash
COMPILER_CACHE_ENDPOINT=http://localhost:23333/ccache/v1/example \
COMPILER_CACHE_TOKEN='<read-write token>' \
make test-compiler-cache
```

## Clean up

```bash
make stop
make test-clean
```

`test-clean` removes the test images and other end-to-end test artifacts; it
never deletes project source files.

## Third-party identity providers

[oidc-casdoor](oidc-casdoor/README.md) is a separate Casdoor test environment
that starts on demand. It uses the local Docker, pinned images and private
state outside the repository. It does not start with the package-manager
tests and does not change an existing Depsilo service. Its real-browser probe
verifies the provider's authorization code with PKCE and its group claims.
That directory's README lists the commands to start, stop and test it.

## Add a fixture

1. Create `testground/docker-<ecosystem>/Dockerfile`.
2. Declare only `ARG DEPSILO_URL`, and derive the ecosystem's proxy route from
   it.
3. Run a small, stable install or download with the real client.
4. Add the ecosystem's name to `TEST_DOCKER_ALL_ECOS` in the Makefile.
5. Run the single-ecosystem target first, then `make test-e2e`.

## npm and Python install benchmark

`scripts/benchmark-install.sh` uses the pinned inputs in
`testground/benchmark/` by default: an npm lockfile for lodash 4.17.21, and
the pure-Python wheel SHA-256 digests of Python requests 2.32.3 with its four
pinned dependencies. The samples give a reproducible small-scale comparison;
they do not stand for a real project.

Run one functional check on a separate instance first, then at least five
rounds on an idle machine:

```bash
bash scripts/benchmark-install.sh --ecosystem npm --runs 5 \
  --depsilo-url https://depsilo.example --out npm-benchmark.json
bash scripts/benchmark-install.sh --ecosystem pypi --runs 5 \
  --depsilo-url https://depsilo.example --out pypi-benchmark.json
```

`--input-dir DIR` replaces the pinned inputs. An npm directory needs a
`package.json` and a version 3 `package-lock.json`; a Python directory needs a
`requirements.txt` whose every line carries an exact version and a SHA-256.
URL dependencies, extra indexes, workspaces and local links are not
supported. Python runs with `--require-hashes --only-binary=:all:` and accepts
no source builds.

This command generates an npm lockfile that keeps exact versions and
integrity hashes:

```bash
npm install --package-lock-only --ignore-scripts --no-audit --no-fund \
  --omit-lockfile-registry-resolved
```

The lockfile it writes leaves out the `resolved` URLs. npm then asks the
selected registry for the download URLs and so gets Depsilo's signed artifact
URLs; an older lockfile with fixed unsigned URLs is refused. The
[npm configuration reference](https://docs.npmjs.com/cli/v10/using-npm/config/#omit-lockfile-registry-resolved)
describes this behaviour.

`--client-image IMAGE` selects the client image. The script uses a local image
first and pulls it when it is missing; every container then uses the same
immutable repository digest (or, for a locally built image, its image ID), and
the report records the image identity and the client version. Each install
uses a new container and a new install directory; the warm-client scenario
reuses only the package manager's download cache. Image checks, readiness
probes and warm-up are not timed; container start and installation are. The
report keeps a copy of the inputs, their SHA-256, each sample's command output,
and the median, minimum and maximum time.

Local HTTP needs `--allow-local-http`, and the address must be reachable from
Docker containers. The operator manages the server cache: the script never
clears it and never assumes that a warm-up makes later requests hit. Every
proxied scenario is marked `server_cache_state: uncontrolled`, and
`measurement_ready: false` says that a completed run does not yet meet every
measurement condition. A formal result also needs the server version, the
isolation and cache-reset steps, the actual hits and the bytes read from
Upstreams; a single smoke run never reports a speedup.

### Controlled cache and cascade evidence

`scripts/benchmark-cascade.py` provides a separate, controlled npm/PyPI check.
It starts four disposable nodes (single, parent, child A, child B), with fresh
container filesystems for every round. It never accepts an existing service
address, mounts a host database, or publishes a service port.
Proxied clients and children use an internal Docker network; only the single
node and parent also join an egress network. The direct baseline client uses
that egress network. A client following a leaked public artifact URL cannot
silently bypass the proxy and make a cache-reuse sample pass.

Build a candidate runtime image, then run:

```bash
docker build --platform linux/amd64 -t depsilo-benchmark:local .
python3 scripts/benchmark-cascade.py --server-image depsilo-benchmark:local \
  --ecosystem npm --runs 5 --out /tmp/depsilo-npm-evidence
python3 scripts/benchmark-cascade.py --server-image depsilo-benchmark:local \
  --ecosystem pypi --runs 5 --out /tmp/depsilo-pypi-evidence
```

The output directory must not exist. Client images are pinned to repository
digests, resolved to immutable image references, and recorded with the server
image/version and input hashes. Each install uses an empty client cache and
installation directory. Fixtures contain historical pinned dependencies for
measurement, not production version recommendations. Use a native Linux amd64
host for performance evidence; emulation is suitable for functional checks only.

Each round checks direct installation, a cold single node, the same warm node,
the first cold cascade child, and a second independent cold child. The warm
single node must deliver bytes without an upstream exchange. The second child
must receive bytes through the parent, while neither it nor the parent opens
a new direct content fetch. PyPI may still perform uncached redirects to locate
an already cached wheel; these exchanges and bytes remain in the totals and
are reported separately as redirect subsets. A 304 revalidation is not a
redirect. Missing metrics, a counter reset, an installation error,
or failed cache evidence make the run fail and retain its diagnostic report.

`report.json` contains per-node direct/peer response-body byte and exchange
deltas, client delivery bytes, installation status, and timing. Raw metric
snapshots and server/client logs remain alongside it; disposable containers and
the network are removed. Direct-client upstream bytes are uninstrumented and
reported as null. Wall time includes container startup and installation, not
image pulls, server startup, or cleanup. Public registry/network conditions can
vary; the tool does not calculate a guaranteed speedup or ISP-billed savings.
Release-age and malware blocklist checks are disabled in these fixtures;
provenance and tamper checks remain enabled. Read the [metric scope](../docs/cascade.md#measure-reuse-across-nodes)
before interpreting results. The local integration suite separately verifies
concurrent fills and explicit fallback behavior without public-network variance.

### Pinned PyTorch and vLLM scenarios

Three pinned install inputs of historical releases are prepared; they are not
recommendations of these versions for production:

| Input directory | Pinned root | Source | Platform |
| --- | --- | --- | --- |
| `benchmark/pytorch-cpu` | `torch==2.8.0+cpu`, 9 pinned dependencies in all | PyTorch CPU index | Linux amd64 / Python 3.11 |
| `benchmark/pytorch-cu128` | `torch==2.8.0+cu128`, 25 pinned dependencies in all | PyTorch CUDA 12.8 index | Linux amd64 / Python 3.11 |
| `benchmark/vllm-pypi` | `vllm==0.10.2`, 156 pinned dependencies including torch 2.8.0 | PyPI | Linux amd64 / Python 3.11 |

`requirements.in` holds the root dependencies, `requirements.txt` the
complete versions and hashes, and `profile.json` the resolution target, the
index and the command that generated them. Resolution used uv 0.12.18; uv's
multi-line requirement continuations are joined into one line. The vLLM
hashes are narrowed to the wheels a recorded Python 3.11 Linux x86_64 client
can use, and every hash is checked against the original resolved lockfile. A
prepared lockfile alone does not prove that every dependency installs through
Depsilo.

```bash
# Run one functional check first; for a formal comparison use --runs 5 on an
# idle native amd64 host.
bash scripts/benchmark-install.sh --ecosystem pypi --pytorch-channel cpu \
  --runs 1 --depsilo-url https://depsilo.example --out pytorch-cpu.json
bash scripts/benchmark-install.sh --ecosystem pypi --pytorch-channel cu128 \
  --runs 1 --depsilo-url https://depsilo.example --out pytorch-cu128.json
bash scripts/benchmark-install.sh --ecosystem pypi \
  --input-dir testground/benchmark/vllm-pypi --platform linux/amd64 \
  --runs 1 --depsilo-url https://depsilo.example --out vllm.json
```

The direct PyTorch baseline uses `https://download.pytorch.org/whl/<channel>/`,
and the proxied runs the default preset `/pypi-torch/<channel>/simple/`. If
the server turns that preset off or renames it, restore the matching test
configuration; the script never edits the instance. The vLLM scenario uses the
releases on PyPI, with no nightly builds, custom CUDA wheels, source builds or
model weight downloads.

`--platform` selects the Docker container architecture explicitly; the image
check uses that platform too, which needs a Docker version that supports
`docker image inspect --platform`. The script checks that the pinned profile
matches the selected platform, channel and actual Python version. An amd64
run emulated on an ARM host is a compatibility check only, not performance
evidence for a native deployment. Installing the CUDA packages does not prove
that a GPU can run them either; an inference acceptance needs a matching
driver, hardware and a separate model scenario.

See PyTorch's [installation notes for earlier versions](https://pytorch.org/get-started/previous-versions/)
for its channels and historical releases, and the
[vLLM 0.10.2 installation guide](https://docs.vllm.ai/en/v0.10.2/getting_started/installation/gpu.html)
for vLLM's requirements.

The functional check for large artifacts gives pip `--timeout 600` by default
(the socket wait, not a deadline for the whole install), to cover slow
downloads and waiting while another request is filling the cache with the same
artifact. `--pip-timeout SECONDS` changes it, from 1 to 3600; the report
records the value used. A formal comparison uses the same timeout for every
scenario, runs them one after another and keeps errors and retries
separately; a longer timeout is never a speedup.

The server downloads PyPI and PyTorch files with a 3-minute timeout for no
read progress, not the cache layer's default 10-minute total limit, so a large
wheel that keeps transferring may take longer than 10 minutes. Index requests
keep the total limit, and the Upstream transport still bounds connecting and
waiting for response headers. An interrupted file, or one with the wrong
length, is never committed to the cache.

When a PyPI or PyTorch file stream fails to read in the middle and the first
response gave a known length, a strong ETag and identity encoding, the server
resumes from the same source at most twice, backing off 100 and then 200 ms.
A resume uses `Range` with `If-Range` and accepts only a 206 whose final URL,
ETag, Content-Range and remaining length all match. Without a strong
validator, when the object changed, when the range is ignored or when the
answer is encoded, the transfer stops instead of appending the retried
response to the bytes already received, and the failed content is never
cached. Resumed reads still count as Upstream traffic. This covers a stream
of the same object breaking off; it does not recover a stalled transfer,
switch sources for a persistently slow one or resume across sources. A
normal slow transfer still follows the no-progress timeout above.

A functional install check of a large dependency set can be split into
preparing the cache and installing. First, on the network where the service
really runs, compare the sustained transfer speed of the candidate Upstreams
for the same wheel, then choose one Upstream for the isolated instance; do not
choose by index latency or a very small Range response alone. Use at most four
clients, each downloading a separate batch of the pinned dependencies, all
through Depsilo, keeping `--require-hashes --only-binary=:all: --no-deps`. An
ARM host can prepare x86_64 wheels with native pip's `download` and the target
Python, ABI and complete compatible platform tags; two independent x86_64
clients then still run the complete install. Record the time, exit status,
artifact hits and actual Upstream traffic of each stage. This procedure is a
functional check after an explicit cache warm-up only; it does not replace the
cold-install comparison above or a GPU inference check.

### LDAP directory authentication

[The isolated LDAP fixture](ldap/README.md) runs pinned OpenLDAP with verified
LDAPS/StartTLS, stable UUIDs and group membership. It checks directory login,
account choice, binding/unlinking, diagnostics, session restart behavior and
real browser flows against an isolated Depsilo instance. It does not touch the
normal development service or its accounts.
