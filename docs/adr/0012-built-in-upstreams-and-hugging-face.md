# ADR-0012: Measured Built-in Upstream Groups and Public-First Hugging Face

**Status:** accepted
**Date:** 2026-12-10
**Companion documents:** [deployment guide](../deployment.md#upstream-selection),
[Admin control plane](../admin-control-plane.md#upstreams),
[threat model](../threat-model.md) §5.13.

## Context

Depsilo's default Upstreams put a mainland-China mirror first and the official
source second, as strict priorities. That order suits an instance in mainland
China and slows down every other one: CI needed a reordered copy of the
example configuration (`E2E_ORIGIN_FIRST`) to finish in time. Setup copied
the defaults into `config.toml`, so a release that fixed a default (a mirror
that stopped serving, such as Azure China's Helm charts, or the missing
official Debian and Ubuntu archives) never reached an installed instance.
Hugging Face was off by default, and when an operator turned it on, Depsilo
forwarded each client's token to whichever Upstream served the request,
hf-mirror.com included. The cache size was a fixed 20 GiB that suits neither
a laptop nor a model server.

The owner's decisions of 2026-12-10 set the direction: serve Chinese and
English audiences at once, lead with zero-config shared caching, keep packages
available rather than block maximally, serve Hugging Face by default, and
make 0.16.0 the last breaking reset, without compatibility shims.

## Decision

1. **One built-in list for every network.** Each ecosystem except Helm and
   Docker pairs its mainland-China mirror or mirrors with the official source,
   all at priority 10 (`internal/ecosystem/defaults.go`). APT adds the official
   Debian (`debian`, `debian-security`), Ubuntu (`ubuntu`) and Ubuntu ports
   (`ubuntu-ports`) archives, each scoped to its repositories by `repos`.
   There is no region question, GeoIP or locale heuristic.
2. **Equal priorities form a measured group.** Distinct priorities keep their
   strict order. Within a group the first-declared member, the incumbent,
   serves while it is healthy and measured; another healthy member takes over
   only when its probe average is at most half of the incumbent's and at least
   50 ms lower. An unhealthy incumbent is skipped, and an unmeasured one yields
   to the fastest measured member. Failover on a failed request stays
   immediate. The member that leads or served a request in the last hour is
   *in use*; an unreachable standby no longer degrades the service status or
   fails `depsilo doctor`.
3. **Probes measure the protocol.** A probe is a `HEAD` of a small protocol
   file of the ecosystem (the catalog's `ProbePath`) on a connection without
   keep-alive. Each start takes three samples two seconds apart and replaces
   the persisted average with their median; the average then follows healthy
   probes only. Five slow successes in a row ask for an early probe, at most
   once a minute.
4. **Depsilo manages the built-in rows.** `builtin_upstreams = true` (written
   by setup, accepted in `config.toml`) imports the built-ins as rows with
   `builtin = true`, which every start brings in line with the running
   release. Editing a row's proxy, `via` or probe settings keeps it managed;
   editing its name, URL, priority, `repos` or `forward_credentials` detaches
   it. A deleted or renamed built-in is tombstoned so that no start re-adds
   it, and **Restore built-in upstreams**
   (`POST /api/v1/admin/upstreams/restore-builtin`) brings back the ones
   whose names no row holds.
5. **Hugging Face is served by default, public first.** hf-mirror.com and
   huggingface.co form its group. A request with a token is first answered
   without it, through the shared cache; only an answer a token could change
   (`401`, `403`, `404`, `429`, `5xx` or a local failure) is retried with the
   token, uncached, at Upstreams with `forward_credentials`. Unset, that is
   `https://huggingface.co` alone; hf-mirror.com never receives tokens. When
   no trusted Upstream answers, the anonymous answer is replayed with an
   `X-Error-Message`. An operator may set `forward_credentials` on another
   host over `https` (or loopback `http`), by config or in Admin; Admin warns
   at the field and before saving, every start logs a warning naming the
   host, and the deployment guide and threat model describe the risk.
6. **The cache sizes itself.** `max_size_gb = 0`, the default, is half of the
   free disk plus what is cached, with a 10 GiB floor capped at 80% of that
   space and a 1 TiB ceiling (100 GiB on S3, 20 GiB when free space is
   unknown). `[cache.ecosystem_share_percent]` caps an ecosystem; Hugging
   Face gets 60%, and a file larger than its share streams without being
   stored.
7. **Owner answers.** Helm has no built-in repository and stays off until an
   operator names one; the Portal's Helm guide says how. Conda keeps the
   Anaconda `defaults` built-ins with a note on Anaconda's license terms for
   organizations of 200 or more people and how to serve conda-forge instead.
   Setup offers one optional outbound proxy, written as
   `[egress] upstream_proxy`, which also carries the blocklist sync and the
   OSV scanner unless they set their own.
8. **Supporting fixes.** A Cargo crate downloads through the `dl` of the
   member that serves it; Maven, RubyGems and CRAN artifacts move on to the
   next member after a `404`; a package route of an ecosystem the instance
   does not serve answers `404 ECOSYSTEM_NOT_SERVED`, and an APT repository
   no Upstream serves `404 APT_REPOSITORY_NOT_SERVED`.

## Consequences

- Mainland instances stay on domestic mirrors, which keeps proxy and
  cross-border bandwidth down; instances elsewhere move to the official
  sources within seconds of starting, and both follow network changes.
- Release fixes to the built-ins reach installed instances at the next start.
- Logged-in Hugging Face users share the cache of public models. Gated and
  private repositories need huggingface.co reachable, for example through
  `[egress] upstream_proxy`.
- The real-client suite runs against the example as it is and waits for the
  first probes; release qualification runs it from a CI runner and from a
  host in mainland China.
- Breaking for 0.16.0: equal priorities change meaning, setup writes
  `builtin_upstreams`, Hugging Face tokens no longer reach untrusted
  Upstreams, the Azure China Helm default and the hidden Alpine default of
  the configuration loader are gone, and `E2E_ORIGIN_FIRST` is removed. No
  compatibility path is kept.

## Alternatives rejected

- A region question at setup, GeoIP, timezone or locale heuristics, or
  separate mainland and global lists: the owner ruled out a region question,
  and the heuristics misjudge proxies, TUN/fake-IP, cascade parents and
  roaming hosts.
- Profiles chosen once by a first-start measurement: an instance that moves
  or gains a proxy keeps a wrong order, and one global decision cannot express
  per-ecosystem differences.
- Pure fastest-member election with timers, or ranking by request latency:
  argmin ignores the cost of proxied official traffic, and request latency
  includes the mirrors' cold fills and would flip leaders.
- Connect-time ranking, exploration traffic, shadow requests of real paths,
  throughput ranking, load-balancing and a shorter global probe interval.
- Forwarding tokens to hf-mirror.com, routing every token-bearing request to
  the official Hub, or caching gated content.
- Copying the built-in lists into `config.toml`, as before: release fixes
  would never reach installed instances.
- Docker Hub on by default: anonymous pull limits, no reach from mainland
  China without a proxy, daemon-level client changes, and config-owned
  registries.
- A Bitnami Helm built-in: the owner chose no built-in chart repository.
