# Depsilo

A self-hosted dependency cache and distribution service for reuse across
machines and networks. Current capabilities and planned work are recorded in
[PRODUCT.md](PRODUCT.md); this glossary defines their vocabulary.

## Language

### Customer & user roles

**Operator**:
The hands-on person who deploys and operates Depsilo, including its cache,
Upstreams, delivery workflows, and policy. Typically a Homelab operator,
technical founder, or DevOps/platform engineer without dedicated artifact staff.
_Avoid_: User (ambiguous with End User), Admin (technical role, not persona), 小李

**End User**:
A developer or CI worker whose dependencies are delivered through Depsilo.
They need dependable installs and may use connection guidance without managing
the service.
_Avoid_: Developer (too broad), Consumer

**Buyer**:
When a team, rather than an individual, adopts Depsilo, the person who signs off
on adoption. This may be a technical founder, engineering lead, or
infrastructure/security owner. Their motivations differ from the Operator's
(bandwidth cost, build continuity, transfer effort, and auditability), even when
one person holds both roles.
_Avoid_: Client, customer (ambiguous with org-level "customer")

### Operator access

**Operator Account**:
The durable Depsilo account through which an Operator accesses Admin. Its
permissions and enabled state belong to the account, independently of the
identity used to sign in.
_Avoid_: End User, Login Identity, SSO user

**Authentication Source**:
A named, independently configured connection through which Depsilo trusts an
external identity provider or user directory. Its durable identity is separate from its display
name and authentication protocol; it is not an Operator Account or a Permission
Source. Its saved settings, running settings, and a particular login-test
result are separate states; enabling a source does not prove its availability.
_Avoid_: Login Identity, Permission Source, Upstream, Casdoor (a provider product)

**Login Identity**:
A proven way to sign in to an Operator Account, such as its local password or
an identity issued through an Authentication Source. Linking adds a sign-in
method to the same account without merging accounts or transferring permissions.
_Avoid_: Operator Account, Permission Source

**Permission Source**:
The authority that determines an Operator Account's role: local administration
or its identity provider. Adding or removing a Login Identity does not transfer
that authority.
_Avoid_: Login method, group membership, project role

**Bootstrap Token**:
The credential that authorizes completing First-run Setup or Reopened Setup.
It exists only while setup is pending, changes on every restart unless the
Operator presets it, and grants no access to packages or Admin.
_Avoid_: Setup token, initial setup token, verification token, signing key, API token

**First-run Setup**:
The flow in which an Operator holding the Bootstrap Token creates the first
Operator Account and the initial configuration of an instance that has no
configuration file. Product messages also call it "initial setup".
_Avoid_: Installation, onboarding (the first-project guidance that follows), initialization

**Reopened Setup**:
Setup that opens again on an instance whose configuration file exists but
where no local administrator can sign in. Finishing it replaces the
configuration file and keeps the previous one as a backup.
_Avoid_: Password reset, reinstall, factory reset

### Product surface

**Ecosystem**:
A package-manager protocol whose metadata and artifacts Depsilo serves, such
as PyPI, npm, or Maven.
_Avoid_: Registry (overloaded with "Docker Registry"), Repo (overloaded with `apt` repo concept), Adapter (that's the code, not the product surface)

**Adapter**:
The internal translator between an Ecosystem's protocol and Depsilo's shared
dependency-delivery behavior. Operators work with Ecosystems rather than Adapters.
_Avoid_: Driver, Plugin (we don't have a plugin system)

**Upstream**:
A remote mirror Depsilo proxies for an Ecosystem (e.g. `tuna.tsinghua` for PyPI). Each Upstream has its own health, latency, and optional HTTP proxy.
_Avoid_: Mirror (Operator-facing the UI uses 上游源), Origin, Source

**Upstream group**:
The Upstreams of one Ecosystem that share a priority. The first-declared member
serves while it is healthy; another takes over only when its probe average is at
most half of the serving member's and at least 50 ms lower. The member that leads
or served within the last hour is **in use**; the others are **standby**.
_Avoid_: Pool (the code's name for all of an Ecosystem's Upstreams), Failover group

**Built-in Upstream**:
An Upstream that Depsilo ships and manages (`builtin_upstreams = true`): every start
keeps it equal to the running release until an operator changes where it points, which
makes it an ordinary Upstream, or deletes it. A deleted built-in, and one renamed, stays
removed under its name until restored.
_Avoid_: Default upstream (the code's catalog type), Preset (that is an extra index family)

**Credential-trusted Upstream**:
An Upstream with `forward_credentials`, the only way a client credential reaches an
Upstream. Unset, it is true for `https://huggingface.co` alone.
_Avoid_: Authenticated upstream, Token upstream

**Cascade Peer**:
A parent Depsilo node that another node can use to reach an Upstream and reuse
cached responses. Each node retains its own cache and policy authority.
_Avoid_: Upstream (a peer is a Depsilo node, not a mirror), Proxy (that is the per-upstream HTTP proxy), Cluster (no shared control plane)

**Web App**:
The one browser application Depsilo serves: one shell, one top bar, one visual
style. Signed out it shows the **Public Pages**; signing in adds the
**Management Workspaces** to the same bar.
_Avoid_: Portal and Admin as two apps, Developer Portal

**Public Pages**:
The pages anyone can open without signing in: Quick Start (`/`, client
connection guidance, with a verify step for signed-in users) and Status
(`/monitor`, service and Upstream health). They read only anonymous endpoints.
The wire names `portal` (the exposure route class and the public-clients route
value) and `agent_setup.portal_url` still name them.
_Avoid_: Portal (former name)

**Management Workspaces**:
The signed-in pages under `/admin/*` where Operators manage the service,
inspect dependency activity, and make policy decisions: Overview, Upstreams,
Cache, Logs, Security, Projects, and, for the `admin` role, the instance pages
(Users, Authentication, Settings). "Admin" remains the short name for this
area and its `/admin` paths; the `admin` role is the account role that sees the
instance pages.
_Avoid_: Admin Panel, a separate Admin app

### Dependency distribution

**Dependency Set**:
The artifacts and metadata required for a declared workload and target
environment. Its scope includes relevant dependency versions and platform
requirements.
_Avoid_: Cache Snapshot, SBOM, entire cache

**Transfer Bundle**:
A verifiable delivery unit containing artifacts, metadata, and a manifest for
moving a Dependency Set, or an increment to one, between nodes.
_Avoid_: Instance Backup, Cache Snapshot, SBOM

**Baseline Inventory**:
The inventory of content a target node is confirmed to hold for a transfer.
It provides the basis for identifying content missing from that target.
_Avoid_: Latest export, source cache, file modification time

**Incremental Transfer**:
Delivery of the content needed beyond a target's Baseline Inventory, together
with the metadata needed for the resulting Dependency Set.
_Avoid_: Binary patch, complete cache copy, Cascade Peer

**Cache Snapshot**:
A named manifest of observed artifact identities and hashes used to select
approved versions. It does not contain the artifact bytes needed for transfer.
_Avoid_: Transfer Bundle, Instance Backup, complete Dependency Set

**Isolated Network**:
A target network that cannot reach public Upstreams and receives dependencies
through an approved offline transfer process.
_Avoid_: Slow network, temporarily unavailable Upstream, Cascade Peer

### Cache

**Immutable Entry**:
A cached file whose identity pins its bytes: a version-pinned,
content-addressed or commit-pinned artifact. It never expires; only LRU
cleanup, a purge or a delete removes it.
_Avoid_: Blob, permanent cache

**Revalidated Entry**:
Cached mutable metadata, such as a package index or a tag, that Depsilo checks
with the Upstream once `cache.metadata_ttl` has passed.
_Avoid_: Stale entry (any entry past its TTL), Index (also an ecosystem term)

**Integrity Mismatch**:
A download whose bytes do not match a digest declared for them by the cache
key, the request's metadata or the response. It is delivered but never cached.
_Avoid_: Tamper (a cached file's first-seen hash that a refill no longer matches), Corruption

**Background Upstream Traffic**:
Upstream bytes no client request carried, such as an index refresh, warmup, or
a download finished after its client left. It counts in the upstream totals.
_Avoid_: Prefetch, Hidden traffic

## Relationships

- A **Buyer** signs off on adoption; an **Operator** runs the product; **End Users** consume it. All three must be satisfied for adoption to stick.
- An **Ecosystem** is the product-language name; an **Adapter** is its implementation. One Ecosystem ↔ one Adapter.
- An **Upstream** belongs to exactly one **Ecosystem**.
- An **Upstream** may egress through at most one **Cascade Peer**; the peer shares cache results, never the database or policy.
- The **Public Pages** serve the first-90-seconds experience; the **Management Workspaces** serve everything after, in the same **Web App**.
- An **Operator Account** may have more than one **Login Identity** while retaining
  one **Permission Source**; using an external identity does not elevate a locally
  managed account's permissions.
- A **Bootstrap Token** authorizes **First-run Setup** and **Reopened Setup**
  only; it is never a **Login Identity**.
- A **Transfer Bundle** carries content for a **Dependency Set**; an
  **Incremental Transfer** accounts for the target's **Baseline Inventory**.
- A **Cascade Peer** requires a network path between nodes; transfer into an
  **Isolated Network** uses an approved offline process.

## Example dialogue

> **Designer:** "Should the audit log filter live on the Status page?"
> **Domain expert:** "No — Status is a Public Page, and audit log review is Operator work. Audit UI lives in the Management Workspaces, which appear only after sign-in."

> **Engineer:** "Does exporting a Cache Snapshot move the dependencies to another network?"
> **Domain expert:** "A Cache Snapshot carries a manifest. A Transfer Bundle must also carry the artifacts and metadata needed for the declared Dependency Set."

> **Engineer:** "Does binding a company login make the company directory authoritative for this account?"
> **Domain expert:** "No. Binding adds a Login Identity. The account's Permission Source is a separate choice, so its local permissions and recovery password remain local."
