# Package rules

Package allow/deny rules are interpreted by the selected package ecosystem.
Depsilo validates and normalizes the complete rule when it is created or
updated; request handling never falls back to a shared, best-effort version
comparator.

## Supported selectors

A package selector can be an exact name, `*`, or a single trailing prefix
wildcard such as `org.apache.*`. A version selector can be `*`, an exact
version, or—where the table permits it—one comparison using `<`, `<=`, `>`, or
`>=`. npm follows that same deliberately small selector grammar: Node-style
compound ranges such as `^1.2.3`, `~1.2`, `1.x`, or `>=1 <2` are rejected.

| Ecosystem | Package-name identity | Version rules |
| --- | --- | --- |
| PyPI | Lowercase; runs of `.`, `_`, and `-` normalize to `-` | PEP 440, including dev/pre/final/post releases and epoch; ranges supported |
| Cargo | Case-sensitive manifest package name | Strict SemVer (`major.minor.patch`); each release component is at most `uint64` (`18446744073709551615`); ranges supported |
| Go | Case-sensitive module path using the Go proxy's official escaping rules | Package-wide and exact-version rules only |
| Maven | Case-sensitive `groupId:artifactId` | Exact versions only; `ComparableVersion` equivalence is used, but ordered ranges are rejected |
| NuGet | Lowercase name | Package-wide and exact-version rules only |
| Conda | `channel/path/name`; the whole name normalizes to lowercase, because anaconda.org ignores the letter case of a channel | Package-wide and exact-version rules only |
| CRAN | Case-sensitive package name | Package-wide and exact-version rules only |
| Alpine | Case-sensitive `branch/repository/architecture/name` coordinate | Package-wide and exact-version rules only |
| APT | Lowercase-only Debian package name | Package-wide rules only until complete versions can be derived from repository indexes |
| npm | Case-sensitive package identity, including historical uppercase names; scoped `@scope/name` coordinates are preserved | Strict SemVer exact versions and one `<`, `<=`, `>`, or `>=` comparison; enforced on authenticated `dist.tarball` URLs |
| Composer | ASCII `vendor/package` coordinate normalized to lowercase | Package-wide rules only because dist URLs may expose a normalized version or reference fallback rather than the declared pretty version |
| RubyGems, Helm | Artifact filenames do not expose an unambiguous package/version boundary | No Package Rule support |
| Docker | OCI registry/image/tag-or-digest identity | No Package Rule support; policy remains owned by the separate OCI control plane |
| Hugging Face | Hub repository identity | No Package Rule support; repository policy remains on the quarantine surface |

## Addresses that name a package

Package Rules, the known-malicious blocklist, snapshot-only mode and the
minimum release age all decide on the package that a download address names. A
package file at an address that does not name it as the protocol does is refused
with `403 PACKAGE_UNIDENTIFIED`; ordinary clients do not ask for one. A Helm
chart whose file name shows no version is the exception: it is served unless a
minimum release age or an active snapshot says otherwise.

| Ecosystem | Where a package is served from |
| --- | --- |
| Go | `<module>/@v/<version>.zip`, both in the proxy's escaped spelling. Directories without a dot before the module, such as `cached-only/`, are not part of its name |
| RubyGems | `gems/<name>-<version>[-<platform>].gem`, also below another directory |
| Maven | `<group>/<artifact>/<version>/<file>`, or the Ivy layout `<group>/<artifact>/<version>/<type>/<file>`; the directories name the package, whatever the file is called |
| Conda | `<channel>/<platform>/<name>-<version>-<build>.conda` or `.tar.bz2` |
| Alpine | `<branch>/<repository>/<architecture>/<name>-<version>.apk`, also below another directory |
| CRAN | `<package>_<version>` with the extension of an R package, in any directory |
| APT | `<package>_<version>_<architecture>.deb`, `.udeb` or `.ddeb`, and `<package>-<version>-<architecture>.deb` of vendors such as Elastic |
| NuGet | `<package base address>/<id>/<version>/<id>.<version>.nupkg` |
| Composer | `dist/<vendor>/<package>/<version>/<reference>.<type>`; the other documents it serves end in `.json` |
| Cargo | `api/v1/crates/<crate>/<version>/download`; the other documents it serves are `config.json` and the sparse index |

Composer and Cargo answer `404` for an address that is neither a package nor
such a document. A PyPI file whose name shows no version follows the rules
[below](#pypi). The path that Depsilo judges is the path it asks the Upstream
for: a doubly escaped character, a query mark or a `;` in it stays part of the
file name.

A NuGet feed announces the base address of its packages in its service index:
nuget.org uses `v3-flatcontainer/`, a private feed such as BaGet `v3/package/`.
A package is served below any of them, because the protocol fixes the rest of
the path. `/nuget/packages/<id>.<version>.nupkg` and the V2 `api/v2/package/`
route are refused; NuGet V3 clients do not use them.

## Automatic OSV scan identities

Automatic vulnerability scans have a separate identity requirement from
Package Rules. Depsilo records an OSV vulnerability check—including a clean
zero-result check—only when the cached package name is authoritative enough to
query the intended package.

| Ecosystem | Automatic OSV scan | Identity status |
| --- | --- | --- |
| PyPI | Enabled for trusted identities | Simple-index keys and strict PEP 427 wheel or PEP 625 sdist filenames are normalized; other artifact filenames stay unidentified and are skipped |
| APT | Disabled | A `.deb` or `.udeb` identifies a binary package, while Debian OSV records use the source package; repository metadata keys identify neither one package nor that mapping |
| npm, Go, Maven | Enabled | Cache identity is accepted only from each adapter's authoritative route or key shape and then ecosystem-normalized |
| Composer | Enabled for trusted identities | Only exact `p2/<vendor>/<package>[~dev].json` metadata and reversible `dist/<vendor>/<package>/<version>/<reference>.<type>` cache keys establish `vendor/package`; `packages.json`, malformed `p2` paths, indexes, and arbitrary passthrough paths stay unidentified and are skipped |
| Cargo | Enabled for trusted artifact identities | Only exact `cargo/crates/<name>/<version>.crate` keys are scanned; sparse-index and other metadata keys stay unidentified and are skipped |
| CRAN | Enabled for trusted artifact identities | Only files named `<package>_<version>` with the extension of an R package are scanned; `PACKAGES` indexes, installers, and ambiguous names stay unidentified and are skipped |
| NuGet | Disabled | Package download paths lowercase the registry's canonical package ID |
| RubyGems | Disabled | Platform artifact filenames do not expose a reversible name/version/platform boundary |
| Conda, Alpine, Helm, Docker, Hugging Face | Disabled | No configured OSV ecosystem mapping |

For Cargo, an ordered comparator admits a prerelease candidate only
when its target is also a prerelease of the same `major.minor.patch` release.
For example, `>= 1.0.0` does not match `1.1.0-alpha`. Numeric prerelease
identifiers are compared as arbitrary-precision decimal values rather than
machine integers. SemVer build metadata does not change precedence, so an exact
`1.0.0+build.1` rule also matches `1.0.0+build.2`.

Bare exact selectors use each dialect's version-precedence equality; they are
not aliases for additional range syntax such as PEP 440's `==` operator. Thus
PyPI `1.0` also matches `1.0.0`, while `1.0+local` remains a distinct exact
version. Operators other than `<`, `<=`, `>`, and `>=` are rejected.

Cargo artifact download URLs carry the case-sensitive crate name and are fully
enforced. Sparse-index filenames are lowercase, so their URL alone cannot
identify the original case-sensitive name; Depsilo skips package-rule
evaluation and automatic OSV scanning for that metadata request instead of
guessing. Only an exact `cargo/crates/<name>/<nonempty-version>.crate` cache key
establishes an automatic-scan identity. The subsequent artifact request is
still evaluated.

Cargo package identities follow the manifest grammar: Unicode alphanumeric
characters plus `-` and `_`, in any position, with no case folding. Depsilo
does not impose `cargo new`'s Rust-identifier checks or crates.io's stricter
ASCII publication policy on packages served by a configured private registry.

For Conda artifacts, every path segment before the architecture and filename is
part of the channel identity. For example, `pkgs/main/numpy` and
`pkgs/r/r-base` retain distinct `pkgs/main` and `pkgs/r` channel paths; they are
not collapsed to a shared `pkgs` channel. Two parts of an anaconda.org address
are not: an access token (`t/<token>/<channel>`) and a label
(`<channel>/label/<label>` or `<channel>/channel/<label>`), so a rule for
`conda-forge/numpy` also covers `conda-forge/label/broken`. A rule that names a
label is rejected. A path on a private server that begins with a directory named
`label` or `channel` has no readable channel, so put that directory in the
Upstream URL.

Conda and Alpine names begin with the directories of the repository. When the
Upstream's own URL already holds them, such as
`https://conda.anaconda.org/conda-forge`, a download address lacks them and a
rule for a package of that name cannot be matched with certainty. Such a
request is treated as an [incomplete identity](#pypi): it is served unless a
rule could decide otherwise. A rule for one package affects only packages with
the same last name part; a rule with a pattern affects all of them. Configure
the Upstream without the channel or branch to use rules.
An Alpine rule names the branch as clients ask for it, so a rule for `v3.21`
does not cover the same packages under `latest-stable`.

CRAN source and binary artifacts carry an unambiguous `name_version` filename,
which counts in every directory: `src/contrib`, its `Archive` and `Recommended`
directories, `bin/`, and the layouts of Bioconductor and Posit Package Manager.
`PACKAGES`, compressed indexes and R installers are skipped.
Maven artifact paths likewise carry an enforceable coordinate and directory
version regardless of packaging extension, classifier or file name. Depsilo
skips `maven-metadata.xml`, `archetype-catalog.xml` and their checksums, whose
paths do not establish one safe artifact target, and files of other types whose
name does not repeat the version, such as `ivy.xml`.

npm package identity is also case-sensitive. Historical registry entries such
as `Express` and `express` can denote different packages, so Depsilo validates
the legacy-compatible package-name grammar and never folds one into the other.
That grammar accepts npm's URL-safe legacy component characters
`A-Z a-z 0-9 . _ ~ ! ( ) * ' -`. Unscoped names cannot start with `.`, `_`,
or `-`, and the reserved names `node_modules` and `favicon.ico` are rejected
case-insensitively. Scoped names must be exactly `@scope/name`; the package
part cannot start with `.`, while legacy names such as `@scope/_pkg` remain
valid. Depsilo retains a 214-character maximum for the complete npm package
name, including `@scope/`. Within a package-rule selector, `*` is reserved for
the complete wildcard or one trailing prefix wildcard; it is not interpreted as
a literal npm package-name character.

A packument's `dist.tarball` may point to an arbitrarily named archive, so
Depsilo never reconstructs a release from the filename. Runtime metadata
instead emits an encrypted, HMAC-authenticated internal URL. The authoritative
release version is the validated key of the packument's `versions` map; it is
not inferred from a `dist` field or archive filename. Before metadata is
cached, the npm adapter validates every such key as strict SemVer and replaces
each tarball URL with an unsigned prepared reference. A fresh response-time
token binds all of the following provenance:

- the exact, case-sensitive package name and validated `versions` map key;
- the route audience (`global` or the exact project slug), so a project URL
  cannot be replayed on the global route or for another project;
- the stable ID of the selected metadata Upstream source;
- the exact resolved `dist.tarball` target, including its encoded path and
  query string, plus the filename derived from that target; and
- the packument's declared `integrity` and `shasum` values when present.

The artifact endpoint verifies that token and resolves the recorded source by
its stable ID before evaluating Package Rules with the authenticated package
and version. A deny returns `403` before quarantine, cache access, or Upstream
network traffic; an integrity/evaluation failure returns `503`. A transient
rule-store failure follows `[policy] on_load_error`: the default uses the
last-known-good snapshot, while an explicit `allow` or `deny` mode applies its
configured no-snapshot decision. Allowed requests then enter
quarantine and malicious-package checks and fetch the recorded target through
that exact source. The Upstream selector is not called again and cannot fail
over to a different registry. The cached packument keeps the source it was
prepared for: its conditional revalidation goes to that source only, and once
the source no longer resolves, the next metadata request prepares the
packument again from the current Upstreams before it answers, so the URLs it
issues name a source that resolves; while no Upstream answers, the cached
copy is served as before. Artifact cache identity is likewise bound to
the source ID, exact target, and declared digest fields, so equal-looking paths
from different sources or targets do not share an object. Binding
`integrity`/`shasum` authenticates what the packument declared and separates
the cache namespace; it is not a claim that Depsilo independently re-hashes
the downloaded payload. Unsigned/direct tarball URLs, including legacy npm
routes, return `404` with the error code `NPM_UNSIGNED_TARBALL`, without
contacting an Upstream or evaluating a guessed version. An npm lockfile
recorded against `registry.npmjs.org`, and a pnpm, Yarn 2+ or Bun lockfile
recorded against another registry, ask for exactly these URLs; an npm
lockfile recorded against another registry bypasses Depsilo instead. See [Node lockfiles](#node-lockfiles).

Each token uses a fresh random nonce with authenticated encryption and an
independently derived outer MAC; normal request logs redact the bearer-token
path segment. With a persisted `auth.jwt_secret`, the signing root is
domain-separated from JWT signing, so a package-lock URL remains valid across
restarts with the same deployment secret; rotating that secret invalidates
existing signed URLs. The exact `change-me-in-production` placeholder is
accepted only for loopback development. In that mode artifact URLs use
process-local random signing keys and therefore become invalid after every
restart. A non-loopback listener rejects an empty, placeholder,
whitespace-padded, or shorter-than-32-byte root secret instead of producing a
forgeable artifact key. The global Package Rules middleware intentionally skips
all npm routes: metadata remains discoverable, and an opaque signed route cannot
be safely interpreted there. Instead, the npm adapter receives a narrow
immutable rule-checking capability through its request scope and evaluates
exact or single-comparator rules only after authenticating the signed
provenance.

Quarantine allow-list globs use the same concrete identity validation without
passing glob metacharacters through the concrete-name parser. Hugging Face
quarantine identities accept `repo`, `owner/repo`, `datasets/repo`, and
`datasets/owner/repo`; the `datasets/` transport namespace is retained and the
complete policy key normalizes to lowercase. The Hub `repo_id` beneath that
namespace is limited to 96 characters, cannot start or end with `-` or `.`,
cannot contain `--` or `..`, and its repository name cannot end in `.git`. A
single-segment identity named `datasets` remains a model repository, not the
dataset namespace. Docker remote names follow the distribution lowercase path
grammar; uppercase or malformed names are rejected rather than silently
lowercased. Alpine glob coordinates retain case, and Conda globs normalize to
lowercase.

Go module paths keep their letter case, as Go defines them. GitHub ignores it,
so `github.com/gin-gonic/gin` and `github.com/Gin-Gonic/gin` are two names of
one repository, and a rule covers only the one it names. The Go command
compares the path with the module's `go.mod`.

An ecosystem wildcard is deliberately narrower than a package wildcard. The
only accepted cross-ecosystem rule is `* / * / *`, which covers every ecosystem
listed in the Package Rule capability table above. It does not cover proxy
surfaces where Package Rules are unavailable (currently Docker, Hugging Face,
RubyGems, and Helm). Select a concrete ecosystem for every package-specific or
version-specific rule so its identity and version semantics are unambiguous.

## Request-path limitations

Dialect comparison is only one half of enforceability. Depsilo exposes a
version selector only when the real proxy request also carries an authoritative
package and complete version. A comparator passing conformance tests does not
make a guessed filename identity safe.

### APT

The APT dialect and its conformance tests correctly compare complete Debian
versions such as `1:1.0-1`. Debian `.deb` filenames omit the epoch, however, so
a download URL does not contain a complete version. Depsilo does not guess that
a missing epoch is zero.

Until an index-derived `Filename` to `Version` mapping is available, APT proxy
downloads reliably enforce package-wide rules only. Creation and update
therefore reject both exact-version and range selectors for APT.
Use a package-wide APT deny rule when enforcement is required. A rule covers
binary packages; the files of a source package (`.dsc`, `.orig.tar.*`) carry
the source name and are not covered.

Automatic APT OSV scanning is also safety-disabled. Debian advisories use the
source package identity, which is not necessarily the binary name in a `.deb`
or `.udeb` filename. Repository selectors and `Packages`/`Sources` metadata
cache keys are not treated as package identities. Scanning can be re-enabled
only after authenticated index data binds each served `Filename` and binary
package to its authoritative source package.

### npm

npm metadata remains discoverable even when a package-wide deny exists. The
global middleware defers every npm route because an artifact filename cannot
prove the selected packument release. End Users must fetch the authenticated
`dist.tarball` URL returned by metadata; the npm adapter then evaluates
package-wide, strict SemVer exact, and one-comparator (`<`, `<=`, `>`, or `>=`)
rules against the signed `versions` map key. A more-specific version rule can
therefore override a package-wide rule. Node-style compound ranges are outside
this grammar, and legacy hand-constructed tarball URLs are rejected.

### Node lockfiles

A lockfile pins each package to a version and a hash. At install time the
client either asks the configured registry for the package's conventional
tarball path, or follows a complete URL that the lockfile recorded. Depsilo
serves an npm tarball only through the signed URL it wrote into package
metadata. A lockfile that was recorded against another registry therefore does
not install through Depsilo as it is: the install fails with `404`, or it
succeeds without using Depsilo.

Either result appears only when the client's own cache is empty, which is the
usual state of a CI job, a container build, or a new machine. A developer
machine that already holds the tarballs installs without asking any registry
and shows no error.

What happens on an empty cache, and what to do, depends on the package manager
and on the registry the lockfile was recorded against:

| Client and lockfile | Install as it is | What to do |
| --- | --- | --- |
| npm, URLs of `registry.npmjs.org` | Fails with `404` | Rewrite the lockfile without URLs; see the steps below |
| npm, URLs of another registry, such as `registry.npmmirror.com` | Succeeds, but downloads from the URLs in `package-lock.json` and bypasses Depsilo | The same steps |
| pnpm, Yarn 2+ | Fails with `404` | Regenerate the lockfile through Depsilo; pnpm 11 and later also need `trustLockfile` |
| Bun, URLs of `registry.npmjs.org` | Fails with `404` | Regenerate the lockfile through Depsilo |
| Bun, URLs of another registry | Succeeds, but downloads from the URLs in `bun.lock` and bypasses Depsilo | Regenerate the lockfile through Depsilo |
| Yarn 1 | Succeeds, but downloads from the URLs in `yarn.lock` and bypasses Depsilo | Regenerate the lockfile through Depsilo |

npm treats the two kinds of URL differently because of its
`replace-registry-host` setting. With the default value `npmjs`, npm replaces
the host of a `registry.npmjs.org` URL with the configured registry and
follows a URL of any other host as recorded. Bun treats the URLs in
`bun.lock` the same way.

A failing client asks for the registry's conventional path, such as
`/npm/left-pad/-/left-pad-1.3.0.tgz`. Depsilo answers `404` with the error
code `NPM_UNSIGNED_TARBALL`, and npm prints the message that comes with it:

```text
npm error 404 Not Found - GET http://127.0.0.1:23333/npm/left-pad/-/left-pad-1.3.0.tgz - The lockfile or client asked for a tarball URL that was not issued by this Depsilo. ...
```

The refused request is listed under Access logs in Admin with status `404`.

An install that bypasses Depsilo prints no error and sends Depsilo no request,
so Depsilo neither caches the packages nor applies package rules to them. An
install without a `404` is therefore no proof that it went through Depsilo.
After an install with an empty client cache, confirm that Access logs list its
tarball requests.

For npm, point the registry at Depsilo, then run both commands in the project:

```bash
npm install --package-lock-only --omit-lockfile-registry-resolved
npm ci
```

The first command rewrites `package-lock.json` without `resolved` URLs and
keeps every `integrity` hash; it downloads no tarballs. The second installs
from the rewritten lockfile. Both steps are needed: passing the flag to
`npm ci` alone does not change an existing lockfile, and the install still
fails or still bypasses Depsilo. Then add this line to the project `.npmrc`,
so that later installs do not record URLs again:

```ini
omit-lockfile-registry-resolved=true
```

A lockfile without `resolved` URLs installs through Depsilo and also directly
from the public registry, so the project can still be built without Depsilo.

pnpm, Yarn 2+, and Bun have no equivalent option. With the registry pointed at
Depsilo, remove the lockfile and install again, so that the client reads
package metadata through Depsilo. This resolves the dependency ranges again,
so review the lockfile changes before committing them.

For pnpm 11 and later, also set `trustLockfile: true` in
`pnpm-workspace.yaml`. These versions compare the tarball URL in the lockfile
with the one in current package metadata, and Depsilo issues a new signed URL
in every metadata response. Without the setting, an install from a lockfile
generated through Depsilo stops with `ERR_PNPM_TARBALL_URL_MISMATCH`.

A lockfile generated through Depsilo records signed URLs of this instance. It
stops working when any of the following changes:

- the address of the instance, because the lockfile holds complete URLs;
- the npm Upstream that supplied the package metadata: a new URL, name, or
  proxy, or deleting the Upstream (Admin warns when you edit its URL); or
- the deployment's signing secret; the description of signed URLs under
  [Automatic OSV scan identities](#automatic-osv-scan-identities) covers
  rotation and restarts.

Completing first-run setup keeps the signing secret and the built-in
Upstreams that it keeps, so a lockfile generated through the instance before
setup keeps working while the instance stays at the same address.

After a change to the Upstream or the secret, the signed URLs return `404`
with an empty body. In each case the lockfile has to be regenerated. Such a
lockfile also does not install directly from the public registry, and
`npm update` rewrites every URL in it even when no version changes, because
each metadata response carries a new signed URL. For npm,
prefer the lockfile without `resolved` URLs: it depends on none of the three
and stays unchanged.

The real-client fixture in `testground/docker-npm` runs the npm steps and the
pnpm install above; its Dockerfile names the client versions.

### Composer

Composer package routes establish the normalized `vendor/package` identity,
so package-wide rules remain enforceable. Dist URLs are not authoritative for
the operator-visible version: they may contain `version_normalized`, or a
reference fallback when no version token is present. Creation and update
therefore reject every Composer version selector.

Automatic OSV scans use the same strict identity boundary. A per-package p2
metadata route must be exactly `p2/<vendor>/<package>.json` (or the Composer
`~dev` variant), and a cached dist mirror key must retain exactly the two
coordinate segments plus a non-empty artifact reference and type. Global
`packages.json`, incomplete coordinates such as `p2/not-a-package`, indexes,
and arbitrary passthrough paths are cacheable but never receive a package name
or a clean OSV receipt.

### PyPI

Range enforcement is limited to artifact paths whose identity follows a
strict wheel filename or PEP 625 `.tar.gz` sdist shape. Legacy multi-hyphen
sdists and alternate archive formats cannot be split safely by searching for a
digit-like suffix; they are never assigned a guessed name or version.

For an artifact with incomplete identity, Depsilo first derives the
unconditional fallback from the highest-specificity PyPI-wide or global
wildcard rule; without one, the fallback is allow. The fallback is applied when
every potentially matching specific rule has the same action. Evaluation fails
closed with HTTP `503` and code `PACKAGE_POLICY_UNEVALUABLE` only when a more
specific rule could change that result. Consequently, a wildcard deny returns
`403`, while an opposing specific override makes the artifact unevaluable.
This behavior is identical for the built-in PyPI route, configured preset
channels, and configured extra PyPI-compatible routes. PEP 658 sidecar files
ending in `.metadata` are metadata rather than artifacts and do not enter this
ambiguity path.

The automatic OSV scanner uses the same strict PyPI artifact identity seam.
Package simple-index cache rows remain trustworthy scan sources. A strict wheel
or PEP 625 sdist can also trigger a scan, but legacy sdists, `.zip` archives,
alternate formats, malformed filenames, and sidecars receive an empty cached
package identity. They therefore neither enqueue an immediate scan nor
participate in a periodic cache scan, and can never produce a guessed clean
check.

### RubyGems and Helm

RubyGems platform artifacts use filenames such as
`nokogiri-1.16.5-x86_64-linux.gem`. Versions and platforms may both contain
dashes, and gem names may also contain dashes, so the request path does not
provide a reliable package/version/platform boundary. Helm chart filenames
have the same package/version boundary problem: both chart names and
prerelease versions may contain dashes.

Depsilo does not expose either ecosystem in the Package Rule form or API, and
does not synthesize a quarantine identity from those ambiguous artifact
filenames. Reliable enforcement requires index or gemspec-derived provenance.
For the same reason, automatic RubyGems vulnerability scans are safety-disabled:
neither an artifact-triggered background scan nor a periodic cache scan records
a filename-derived identity as clean.
Minimum release age is a separate seam and does not rely on filename guessing:
it requires exactly one authoritative compact-index match across every hyphen
split, resolves `created_at` and the checksum from that entry, and fails closed
when the index is unavailable or the artifact is ambiguous. Enabling it adds no
Package Rule or OSV-scan support for RubyGems.
Helm's minimum-release-age gate follows the same principle from `index.yaml`:
the identity must come from exactly one entry whose declared URL matches the
request and whose name/version reconstruct the filename, the chart's
Last-Modified supplies the approximate timestamp, and an artifact the index
does not declare is refused. Neither seam exposes Helm in the Package Rule form
or API.
The known-malicious dataset covers RubyGems under the same compact-index
identity, and platform artifacts inherit the dataset row of their base
version. Without a positive RubyGems release age, a gem whose identity cannot
be resolved is checked under every reading of its filename and refused only
when one is a known-malicious version or snapshot-only mode excludes every
reading. Automatic vulnerability scans stay disabled for RubyGems; this is
malware blocking, not CVE scanning.
Docker is also outside the Package Rule seam; its registry/image/tag-or-digest
identity remains owned by the separate OCI control plane. Docker's
minimum-release-age gate lives on that same OCI route (see
`docs/specs/2026-10-06-min-release-age-provenance.md`): it is opt-in through
`supply_chain.observation_sources`, measures the first time this instance saw
the resolved digest, and does not add Docker to the Package Rule or OSV-scan
identity surfaces.
Hugging Face repository identities remain on the quarantine surface and are
not selectable as Package Rules.

## Validation and runtime safety

Rules retain both the operator-entered values and the normalized values used by
the evaluator. Creates and updates validate the entire resulting rule before
one atomic database write. Unsupported ranges and malformed versions return a
client error instead of being guessed at request time.

### Deterministic winner selection

When more than one rule matches, the Engine compares an explicit lexicographic
tuple, from left to right. Higher values win at the first differing component:

```text
(priority, ecosystem, package, version, action, id)
```

The current schema has no operator-facing priority column, so `priority` is a
reserved extension point and is `0` for every persisted rule. Selector ranks
are exact ecosystem `2` > wildcard ecosystem `1`; exact package `2` > trailing
prefix `1` > wildcard `0`; and exact version `2` > range `1` > wildcard `0`.
At equal selector specificity, `deny` wins (`action=1`), and the higher
database ID wins the final stable tie-break. The ID rule preserves the
historical newest-row behavior without depending on query order.

The Store's `created_at DESC, id DESC` ordering is useful for presentation and
snapshot loading only; it is not policy semantics. Reordering rows cannot
change the decision.

The authenticated `POST /api/v1/admin/rules/test` endpoint evaluates one
`ecosystem`/`package`/`version` coordinate and returns the decision, the
winning rule, every matching candidate in winner-first order, each candidate's
`match_levels` (`exact`, `prefix`, `range`, or `wildcard`), its numeric
specificity tuple, and `precedence_reason`. `reason` remains the operator's
business/audit reason; `precedence_reason` explains which tuple dimension made
the winner prevail. A request with no matching rule returns `candidates: []`,
`precedence_reason: "default_allow"`, and the existing default-allow decision.

If persisted raw and normalized values disagree, or a matching request version
cannot be interpreted by its ecosystem dialect, the package request fails
closed with HTTP `503` and code `PACKAGE_POLICY_UNEVALUABLE`. A transient rules
database read failure follows the explicit `[policy] on_load_error` policy. By
default, `use_stale_then_allow` keeps evaluating the last successful immutable
snapshot, so a temporary storage outage does not become a package outage;
`use_stale_then_deny`, `allow`, and `deny` provide the other documented
fallback choices. If no snapshot has ever loaded, the two
`use_stale_then_*` modes select their final allow/deny behavior. Semantic,
malformed-row, and integrity errors never use these availability fallbacks and
fail closed.

## Policy refresh failures and observability

The evaluator keeps a last-known-good compiled snapshot after its 30-second
freshness window. A successful database read atomically publishes a new
snapshot and clears the degraded state. When a refresh cannot reach the rule
store, a `use_stale_then_*` mode continues to evaluate that old snapshot,
marks policy `degraded`, and records the snapshot age; it never silently turns
the rule engine off. A process with no successful snapshot uses the configured
final allow/deny choice and reports an `unavailable` policy status (with the
degraded metric set) until a read succeeds.

Set the behavior explicitly in `config.toml`:

```toml
[policy]
on_load_error = "use_stale_then_allow" # use_stale_then_allow | use_stale_then_deny | allow | deny
```

Each refresh failure is logged with the error, selected mode, and snapshot age.
Prometheus exposes `depsilo_policy_snapshot_loaded_timestamp`,
`depsilo_policy_snapshot_age_seconds`, `depsilo_policy_refresh_failures_total`,
and `depsilo_policy_degraded`. The authenticated
`GET /api/v1/admin/policy/status` endpoint returns the same state for operators;
the Admin shell displays a warning such as “Policy rules are using a stale
snapshot. Last successful refresh: 12 minutes ago.” The public `/ready`
response keeps policy degradation informational (the service can remain ready)
and includes `policy.status` plus `policy.using_stale_snapshot` when the
policy provider is present.

## Automatic vulnerability blocking

Automatic vulnerability blocking is safety-disabled for every ecosystem. An
OSV affected set is the union of its ordered ranges and explicitly listed
versions, and its range timeline uses version precedence directly. Package Rule
comparators instead follow each package manager's requirement semantics. For
example, Cargo comparators exclude unmentioned prereleases, and PEP 440 `<`
comparators exclude some prereleases of a final target. Reducing an OSV
`introduced: "0"` / `fixed` interval to `< fixed` can therefore leave affected
prereleases unblocked; disjoint events, `last_affected`, `limit`, and explicit
version entries introduce additional shapes that the current selector grammar
cannot represent losslessly.

The scanner continues to retain advisory and vulnerability-check data, but it
does not create Package Rules from that data. Use any reviewed manual selector
permitted by the capability table, including single comparators for PyPI,
Cargo, and npm. Re-enabling requires a separate OSV interval policy seam
rather than reusing Operator-authored dependency comparator semantics.
