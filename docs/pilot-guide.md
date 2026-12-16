# Pilot guide

This guide is for a team that tries Depsilo on its own network for a few
weeks and wants to know whether it is worth keeping. It lists what to set up,
what to try, and what to record, so that the result can be judged on numbers
rather than impressions. Use public dependencies only: no private packages,
production credentials or unpinned dependency trees.

## Install and connect a client

With Docker:

```bash
docker run -d --name depsilo -p 23333:23333 \
  -v depsilo-data:/root/.depsilo --restart unless-stopped \
  ghcr.io/depsilo/depsilo:latest
```

Or as a binary:

```bash
curl -fsSL https://depsilo.com/install.sh | bash
depsilo serve
```

If the installer download fails (for example `curl` reports 403), nothing is
installed: download the archive for your platform from
[GitHub Releases](https://github.com/depsilo/depsilo/releases), unpack it and
put `depsilo` on your `PATH`.

Package downloads work as soon as Depsilo starts; creating an administrator
at `/admin` is needed only for the management workspaces. Open
`http://<server>:23333/` (Quick Start) and follow the commands for your
package manager; signed in, its last step verifies the first request. In
a Python or Node project, install one pinned dependency, then install it again
from a clean environment or another machine, and confirm that the second
install is served from the cache. A Node lockfile written against another
registry needs the adjustment in [Node lockfiles](package-rules.md#node-lockfiles)
first; otherwise installs answer 404 or go around Depsilo.

Start every pilot on 0.16.0 or later with an empty state directory: releases
before 0.16.0 cannot be upgraded in place.

## Rehearse a failure and a recovery

In a dedicated test project, stop an Upstream or point a test Upstream at an
unreachable address, and record a failed request and how Admin shows the
Upstream failure. Restore the Upstream, retry the same pinned version, and
confirm that the success is shown apart from the earlier failure. Put the
original configuration back afterwards, and never run destructive steps
against a production Upstream.

Create a backup with `depsilo backup`, stop the service, move the state
directory aside, restore the backup, start again, and check that the
administrator login, package rules and cached test dependencies are there.
The [backup guide](deployment.md#back-up-and-restore) lists what an archive
contains; a backup is not an archive of cached packages.

## What to record

- Operating system, installation method, Depsilo version and commit.
- Size of the projects that use it (count of public dependencies only).
- From Admin **Overview**, for the pilot period: bytes served to clients,
  bytes fetched from Upstreams and the cache hit rate, per ecosystem when it
  matters. These are the numbers that show what the cache saved.
- Install times of a first install and of a repeat install from a clean
  client, and whether the repeat install was a cache hit.
- The time, request path and recovery of the Upstream failure rehearsal.
- Whether an upgrade or a restore kept logins, rules and configuration.
- If you deliver dependencies into an isolated network: whether
  `depsilo distribution prepare`, `export`, `import --activate` and the
  install on the isolated side worked, and where they did not.
- The most confusing text in the interface, and any missing state or next
  step.
- Whether you will keep using it, and what support you would need.

Share the results in
[GitHub Discussions](https://github.com/depsilo/depsilo/discussions) (Show and
tell), or report a problem through an
[issue form](https://github.com/depsilo/depsilo/issues/new/choose). To attach
a diagnostic report, run:

```bash
depsilo diagnose --out depsilo-diagnostic.json
```

Read the file before you share it and remove host names, paths and anything
private; never paste `config.toml`, tokens, passwords or lists of private
packages. A diagnostic report supplements logs and reproduction steps; it
does not replace them.
