# Documentation

Start with the [project overview](../README.md) or [中文介绍](README_zh.md).
Use the guides below for the task at hand. Guides are in English unless a row
says otherwise.

## Deploy and use

| Task | Guide |
| --- | --- |
| Install, initialize, or upgrade | [Deployment](deployment.md) · [Upgrade](deployment.md#upgrade) |
| Script the first run without the browser | [Scripted setup](deployment.md#scripted-setup) |
| Fix a first run that does not work | [If the first run goes wrong](deployment.md#if-the-first-run-goes-wrong) |
| Change `config.toml` of a container | [Editing config.toml in a container](deployment.md#editing-configtoml-in-a-container) |
| Serve HTTPS with your own certificate | [HTTPS from certificate files](deployment.md#https-from-certificate-files) |
| Serve clients through a reverse proxy | [Reverse proxy and TLS](deployment.md#reverse-proxy-and-tls) |
| Remove Depsilo | [Uninstall](deployment.md#uninstall) |
| Find configuration fields and defaults | [Configuration reference](../config.example.toml) |
| Install a Node project whose lockfile was created against another registry | [Node lockfiles](package-rules.md#node-lockfiles) |
| Choose supply-chain controls | [Policy overview](supply-chain.md) · [Package rules and ecosystem coverage](package-rules.md) |
| Connect a login provider or directory | [OIDC](oidc.md) · [LDAP / LDAPS](ldap.md) |
| Connect ccache or sccache | [Compiler cache](compile-cache.md) |
| Connect coding agents or MCP clients | [AI coding agents](deployment.md#ai-coding-agents) |
| Share cached downloads between instances | [Cascade](cascade.md) |
| Deliver Python dependencies into an isolated network | [Dependency sets](distribution.md) · [Isolated mode](distribution.md#isolated-mode) |
| Verify cache reuse and cascade traffic | [Controlled benchmark](../testground/README.md#controlled-cache-and-cascade-evidence) |
| Run a pilot and measure what the cache saves | [Pilot guide](pilot-guide.md) |

## Operate and secure

| Task | Guide |
| --- | --- |
| Check service health and diagnose failures | [Diagnostics](deployment.md#health-checks) · [Self-test checklist](self-test-checklist.md) |
| Back up and restore an instance | [Back up and restore](deployment.md#back-up-and-restore) |
| Recover a lost administrator password | [Administrator access](deployment.md#administrator-access) |
| Understand Admin APIs and configuration ownership | [Admin control plane](admin-control-plane.md) |
| Forward audit events and verify the audit chain | [SIEM audit routing](siem-audit-routing.md) |
| Verify signed releases, images, and SBOMs | [Release verification](release-verification.md) |
| Check compatibility and migration promises | [Compatibility policy](compatibility.md) |
| Review security boundaries or report a vulnerability | [Threat model](threat-model.md) · [Security policy](../SECURITY.md) |
| See release changes | [Changelog](../CHANGELOG.md) |

## Develop and contribute

| Task | Guide |
| --- | --- |
| Install tools and run a local service | [Development quick start](development/quick-start.md) |
| Understand runtime ownership | [Architecture](development/architecture.md) |
| Find the files for a change | [Change map](development/change-map.md) |
| Choose the right checks | [Testing](development/testing.md) |
| Work on Python offline delivery | [First milestone specification](specs/2026-10-26-python-offline-distribution.md) · [Serving specification](specs/2026-11-30-python-offline-serving.md) · [Acceptance fixture](../testground/offline-pypi/README.md) |
| Work on shared UI components | [Frontend component ownership](development/frontend-components.md) |
| Contribute a change | [Contributing](../CONTRIBUTING.md) |

Coding agents should begin at [AGENTS.md](../AGENTS.md). Product scope lives in
[PRODUCT.md](../PRODUCT.md); shared domain vocabulary lives in
[CONTEXT.md](../CONTEXT.md).

## Decisions and historical evidence

- [Architecture decisions](adr/) record accepted choices. Read the decisions
  relevant to the module being changed.
- [Cache and distribution direction](adr/0008-dependency-cache-and-distribution.md)
  records the current priorities: bandwidth reuse, cascade, and offline
  dependency delivery, with current runtime boundaries preserved.
- [Free self-hosted product](adr/0010-free-self-hosted-product.md) records
  that every capability is free without limits; it supersedes the
  usage-limited free edition of ADR-0009.
- [Artifact freshness and integrity](adr/0011-artifact-freshness-and-integrity.md)
  records that versioned artifacts never expire, metadata revalidates with
  conditional requests, downloads are verified against declared digests and
  cleanup is LRU-only.
- [Measured built-in Upstream groups](adr/0012-built-in-upstreams-and-hugging-face.md)
  records the built-in Upstreams for every network, the equal-priority
  measured groups, public-first Hugging Face tokens and the automatic cache
  size.
- [One web app](adr/0013-one-web-app.md) records that Quick Start, Status and
  the management workspaces share one shell, top bar and visual style, that
  first-client verification is the last step of Quick Start, and that the
  anonymous data boundary is unchanged.
- [Specs](specs/) and [research](research/) are dated evidence, not current
  implementation instructions. The running code and current guides may have
  evolved since they were written.
- [DIRECTION.md](DIRECTION.md) is a historical strategy snapshot;
  [PRODUCT.md](../PRODUCT.md) is the current product authority.

Completed task plans stay in Git history rather than the default documentation
path, so new contributors can find current guidance first.
