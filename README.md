<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-stacked-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/brand/logo-stacked-light.svg">
  <img src="docs/brand/logo-stacked-light.svg" alt="Depsilo" width="180">
</picture>

**A self-hosted dependency cache and distribution service.**

Developer machines, CI jobs and agent sandboxes share one cache on your
network, which reduces repeated downloads from the internet. Keep your package
managers; only the download address changes.

[![Release](https://img.shields.io/github/v/release/depsilo/depsilo)](https://github.com/depsilo/depsilo/releases)
[![CI](https://github.com/depsilo/depsilo/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/depsilo/depsilo/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[Quick start](#quick-start) &bull;
[Documentation](docs/README.md) &bull;
[Website](https://depsilo.com/en/) &bull;
[中文](docs/README_zh.md)

</div>

## How it works

Without a shared cache, every developer machine, clean CI run and container
build downloads the same packages from the internet again. Depsilo sits between
your machines and the public registries: the first request for a package
fetches it and keeps a copy, and later requests from any machine are answered
from that copy.

```mermaid
flowchart LR
    dev["Developer machines"] --> depsilo
    ci["CI workers"] --> depsilo
    agents["AI coding agents"] --> depsilo
    depsilo["Depsilo on your network<br/>cache · policies · dashboard"]
    depsilo -- "only what is not cached yet" --> upstream["Upstream registries<br/>PyPI · npm · Maven Central · Docker Hub · …"]
```

To connect a tool, you change where it downloads from. The home page writes the
exact lines for your address and package manager, for example:

```bash
pip config set global.index-url https://depsilo.example.com/pypi/simple/
npm config set registry https://depsilo.example.com/npm/
```

## Quick start

You need Docker. No repository checkout or configuration file is required.

### 1. Start Depsilo

```bash
docker run -d --name depsilo \
  -p 23333:23333 \
  -v depsilo-data:/root/.depsilo \
  --restart unless-stopped \
  ghcr.io/depsilo/depsilo:latest
```

Package downloads need no sign-in, and `-p 23333:23333` publishes the port on
every network interface of the host, so run this on a network you trust. To try
Depsilo on one machine only, use `-p 127.0.0.1:23333:23333`.

### 2. Connect a client

Open **<http://127.0.0.1:23333>**: Quick Start, with the service status one
tab away. Downloads already work through the built-in
upstreams, which pair a mainland-China mirror with the official source of each
ecosystem (NuGet has only the official source); APT includes the official
Debian and Ubuntu archives. Depsilo measures both from where it runs and keeps
the mirror unless the official source answers at least twice as fast, so the
same defaults work in mainland China and elsewhere. The cache sizes itself from
the free disk space. Choose your package manager and apply the lines it shows
on each machine that installs dependencies, or choose **AI setup** to hand that
to a coding agent.

The commands use the address in your browser. For clients on other machines,
open Depsilo at the server's network address, such as
`http://<server-address>:23333`, and copy them from there; this needs the port
published beyond `127.0.0.1`, as step 1 does.

### 3. Create an administrator (optional)

Statistics, upstreams, policy and users live in the management workspaces at
**<http://127.0.0.1:23333/admin>**, which join the same top bar once you sign
in. There is no default password. Through
Docker's published port, creating the first administrator asks for the
bootstrap token:

```bash
docker exec depsilo depsilo setup token
```

Upstreams can be changed on the setup page or later under **Upstreams**.
Signed in, the last step of each Quick Start guide, **Verify the first
request**, confirms a client's requests and cache results; setup finishes
there.

The `depsilo-data` volume keeps configuration, credentials, the database and
the cache. Depsilo downloads an ecosystem's known-malicious package data the
first time it serves a package from that ecosystem, once and resumably: about
12 MB for PyPI and about 200 MB for npm. Afterwards it checks hourly for
changes, a few MB a day. Until an ecosystem's data has arrived, its packages
are served unchecked. For a lasting deployment, pin a release tag instead of
`latest` and use a [TLS reverse proxy](docs/deployment.md#reverse-proxy-and-tls)
for remote access. The [deployment guide](docs/deployment.md) covers Compose,
custom ports and directories, backups and upgrades.

<details>
<summary>Prefer a binary? Linux / macOS</summary>

```bash
curl -fsSL https://depsilo.com/install.sh | bash
depsilo serve
```

Open <http://127.0.0.1:23333> and connect clients as above. Opened on the same
machine, <http://127.0.0.1:23333/admin> creates the administrator without the
bootstrap token. The binary listens on `127.0.0.1` only; to serve other
machines or run it in the background, see
[binary installation](docs/deployment.md#binary-installation).

If the installer download fails (`curl` reports an error such as 403), nothing
is installed. Download the archive for your platform from
[GitHub Releases](https://github.com/depsilo/depsilo/releases) instead, extract
it, and put `depsilo` on your `PATH`.

</details>

## Features

- **One cache for every machine.** Developers, CI and agent sandboxes reuse
  what any machine has already fetched, so each package version crosses your
  link once. Downloads are checked against the digests their registry
  declares. The cache lives on local disk or S3.
- **See whether it is working.** The dashboard shows service health, cache
  hits, upstream traffic and recent requests.
- **Control what gets installed.** Block known-malicious packages, and apply
  package rules, a minimum release age and snapshots. Coverage varies by
  ecosystem; see [supply-chain controls](docs/supply-chain.md).
- **Deliver dependencies into isolated networks.** Prepare a Python dependency
  set on a connected instance and serve it on a network without internet
  access; see [isolated networks](#isolated-networks).
- **Let a coding agent do the setup.** The home page offers a prompt for Claude
  Code, Cursor, Copilot Chat, Codex and similar agents. It asks the agent to
  show its plan and wait for your approval before editing. `depsilo init-agent`
  and MCP are [also available](docs/deployment.md#ai-coding-agents).
- **Use your team's login.** Sign in through OIDC providers or LDAP
  directories, with local accounts still available.
- **Extend it later.** Chain instances so one fills its cache through another
  ([cascade](docs/cascade.md)), or share compiler output between build machines
  ([ccache and sccache](docs/compile-cache.md)).

Depsilo runs as a single binary or Docker container, backed by SQLite. It is
MIT-licensed and free without limits: there are no paid features, license keys
or usage caps. It collects no telemetry.

## Isolated networks

On a connected instance, `prepare` resolves a requirements file with pip inside
a Linux/amd64 Python container, through that instance, and stages the wheels as
a dependency set. `export` writes the set to a signed transfer bundle, which you
carry across by your approved process. The instance on the isolated network runs
with `[offline] enabled = true`: it checks the signature, imports the set and
serves it on its usual `/pypi/simple/`, without contacting any upstream.

```bash
# On the connected instance
depsilo distribution prepare --requirements requirements.txt --python 3.11 --name web
depsilo distribution export <set-id> --out web.depsilo-bundle.tar

# On the isolated instance
depsilo distribution import --bundle web.depsilo-bundle.tar --activate
```

The commands need a read-write administrator API token in `DEPSILO_TOKEN`, and
`prepare` needs Docker. The scope today is Python wheels for Linux/amd64,
delivered as complete bundles. The
[dependency-set guide](docs/distribution.md) covers setup, including the
transfer keys that sign and verify bundles.

## Supported clients

| Area | Clients and ecosystems |
| --- | --- |
| Python | pip, uv, Poetry, Pipenv, PDM |
| JavaScript | npm, pnpm, Yarn, Bun |
| JVM | Maven, Gradle, sbt |
| Other language packages | Go, Cargo, RubyGems / Bundler, Composer, NuGet |
| Linux and Kubernetes | APT, Alpine apk, Helm |
| Data and models | Conda, R / CRAN, Hugging Face |
| Container images | Docker / OCI pulls, including containerd and Podman |
| Compiler caches | ccache and sccache; [separate setup](docs/compile-cache.md) |

Only Docker needs [additional setup](docs/deployment.md#optional-ecosystems),
and Helm a [chart repository](docs/deployment.md#optional-ecosystems) of your choice. Hugging
Face is served by default, and Depsilo sends a client's `HF_TOKEN` only to
huggingface.co.
A Node project whose lockfile was created against another registry needs a
[one-time lockfile change](docs/package-rules.md#node-lockfiles) before its
installs go through Depsilo.

## What it does not do

- **It does not host your own packages.** Depsilo caches what it fetches from
  upstream registries. There is no private publishing, and Docker support is a
  pull-through cache without image push.
- **It does not run as a cluster.** Each instance owns its database and
  configuration; shared-database HA is not supported. Independent instances can
  be chained with [cascade](docs/cascade.md), which needs a network path
  between them.
- **It does not deliver every ecosystem offline yet.** Offline delivery covers
  Python wheels for Linux/amd64. Incremental bundles and an Admin page are
  planned; other ecosystems depend on demand. Without a prepared set, an
  instance can serve cached content through some
  [upstream failures](docs/deployment.md#when-upstreams-are-unreachable), but a
  cache is not a complete offline copy.

See [product scope](PRODUCT.md) for the full capability boundaries.

## How it compares

| If you need | Consider | Where Depsilo differs |
| --- | --- | --- |
| Private packages next to proxied ones, many formats, HA | Nexus Repository, Artifactory | Depsilo proxies only, with no publishing and no HA, and runs as one container or binary with SQLite and no configuration file |
| A private npm registry | Verdaccio | Depsilo has no publishing, and covers 13 package ecosystems plus Docker images and Hugging Face models in one service |
| A private Python index with uploads | devpi | Depsilo has no uploads; it caches PyPI and the PyTorch indexes and delivers prepared Python sets to isolated networks |
| A Go module proxy | Athens | Depsilo caches Go modules next to the other ecosystems and relays the checksum database |
| An APT cache | apt-cacher-ng | Depsilo caches APT next to the other ecosystems |
| A container registry with push and scanning | Harbor | Depsilo is a pull-through cache for images only |

Depsilo fits when many machines on one network (developer machines, CI
runners, agent sandboxes) download the same public dependencies, and the
goal is to fetch each one once, with as little setup as possible.

## Project status

Depsilo is pre-1.0. From 0.16.0, an upgrade keeps your data: the database
migrates in place, and changes to the configuration file and the HTTP API
are announced a release ahead, as the
[compatibility policy](docs/compatibility.md) describes. Releases before
0.16.0 cannot be upgraded in place; start 0.16.0 with an empty state
directory. Run `depsilo backup` before an upgrade.

## Find the next step

| I want to… | Guide |
| --- | --- |
| Deploy, back up, upgrade, or troubleshoot | [Deployment](docs/deployment.md) · [Back up and restore](docs/deployment.md#back-up-and-restore) · [Upgrade](docs/deployment.md#upgrade) · [Configuration reference](config.example.toml) |
| Script the first run or recover administrator access | [Scripted setup](docs/deployment.md#scripted-setup) · [Administrator access](docs/deployment.md#administrator-access) |
| Configure package policies | [Supply-chain controls](docs/supply-chain.md) · [Package rules](docs/package-rules.md) |
| Deliver dependencies into an isolated network | [Dependency sets](docs/distribution.md) · [Isolated mode](docs/distribution.md#isolated-mode) |
| Connect an identity provider or directory | [OIDC](docs/oidc.md) · [LDAP / LDAPS](docs/ldap.md) |
| Connect build machines or coding agents | [Compiler cache](docs/compile-cache.md) · [AI agents / MCP](docs/deployment.md#ai-coding-agents) |
| Share caches between independent instances | [Cascade](docs/cascade.md) |
| Secure an instance or verify a release | [Security](SECURITY.md) · [Release verification](docs/release-verification.md) |

Browse the [documentation map](docs/README.md) for operations, APIs, and
architecture, or the [changelog](CHANGELOG.md) for release history.

## Feedback

Report a problem or ask for an ecosystem or client through an
[issue form](https://github.com/depsilo/depsilo/issues/new/choose). Ask
questions, share your results or suggest ideas in
[Discussions](https://github.com/depsilo/depsilo/discussions). Report a
vulnerability privately, as [SECURITY.md](SECURITY.md) describes.

## Contributing

Start with the [development quick start](docs/development/quick-start.md) and
[contribution guide](CONTRIBUTING.md). Coding agents should read [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE). This README describes the current `master` branch; for an
installed release, read the documentation at that release's tag, for example
`https://github.com/depsilo/depsilo/tree/v0.16.0/docs`.
