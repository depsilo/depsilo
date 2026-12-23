# Change map

Start at the owning module, then follow its interface and nearby tests. Broad
repository searches should confirm a path, not substitute for finding the
owner.

| Change | Primary files | Closest tests | Extra reading |
| --- | --- | --- | --- |
| CLI command or flag | `internal/cli/`; a command is registered once, in the `commands` table of `internal/cli/root.go` | `internal/cli/*_test.go` | [CLI conventions](quick-start.md#cli-conventions) |
| Startup or shutdown | `internal/server/` | `internal/server/*_test.go` | [Architecture](architecture.md) |
| Config field or precedence | `internal/config/`, `config.example.toml`; a filesystem path setting also joins `resolveConfigPaths` in `internal/config/paths.go`, which resolves it against the state directory | `internal/config/*_test.go` | Admin authority guide, [Default paths](../deployment.md#default-paths) |
| Package protocol | `internal/adapter/<ecosystem>/` | adjacent adapter tests | relevant dated spec only if needed |
| Shared cache behavior | `internal/cache/` | adjacent cache tests | cache interfaces in source |
| Index refresh | `internal/cacheindex/` (cache key to public route), `internal/api/cache_index_refresh.go` (replays the route) | `internal/cacheindex/*_test.go`, `internal/api/cache_index_refresh_test.go`, `internal/ecosystem/coverage_test.go` | none |
| Retained dependency-set preparation | `internal/distribution/`, `internal/api/admin/distribution.go`, `internal/cli/distribution.go`, `internal/cli/distribution_transfer.go` | distribution Store/storage/transfer, API, and CLI tests; `make test-s3` for S3; `make test-offline-acceptance` end to end | [Preparation catalog and transfer bundles](../distribution.md) |
| Upstream selection/health | `internal/upstream/` (measured groups in `rank.go`, probes in `probe.go` and `health.go`, built-in rows in `bootstrap.go`) | adjacent upstream tests, `tests/integration/selection_test.go` | ADR-0001, ADR-0012, Admin authority guide |
| Upstream egress guard, default proxy, declared private ranges, check failure reasons | `internal/egress/`, `internal/upstream/request.go`, `internal/upstream/failure.go`, `internal/config/egress.go`; Docker registries: `internal/adapter/docker/egress.go` | `internal/egress/*_test.go`, `internal/upstream/egress_failure_test.go`, `internal/upstream/request_test.go`, `internal/adapter/docker/egress_test.go`, `internal/server/docker_egress_test.go` | [Upstream network egress](../deployment.md#upstream-network-egress) |
| Public/Admin HTTP contract | `internal/api/`; response bodies are typed in `internal/api/contract/` and `make generate` writes `web/src/lib/generated/apiContract.ts` (re-exported by `web/src/lib/adminApi.types.ts`). That file writes by hand only request bodies, queries, and narrowed views of the generated types | adjacent contract/handler tests, `internal/api/contract/rules_test.go`, `internal/api/error_body_test.go`; `internal/api/testdata/routes.golden` lists every route with the access it requires, and `DEPSILO_UPDATE_GENERATED=1 go test ./internal/api -run TestRouteAccessTable` rewrites it | Admin authority guide, `internal/api/contract/doc.go` |
| First-run setup and operator credentials | `internal/api/setup.go`, `internal/api/setup_validation.go`, `internal/api/auth.go`, `internal/api/admin/user.go`, `internal/credential/`, `internal/config/bootstrap_runtime.go`, `internal/config/setup_backup.go`, `internal/cli/setup.go`, `internal/cli/resetpassword.go`, `web/src/setup/`, `web/src/lib/passwordPolicy.ts` | `internal/api/setup_test.go`, `internal/api/auth_test.go`, `internal/credential/*_test.go`, `internal/cli/setup_test.go`, `internal/cli/resetpassword_test.go`, `web/unit/passwordPolicy.test.ts`, `web/unit/setupDraft.test.ts`, `web/e2e/auth-setup-state.spec.ts` | The password rules exist twice: `internal/credential/policy.go` and `web/src/lib/passwordPolicy.ts`. Change both and add a case to the shared vectors in `internal/credential/testdata/password_vectors.json`, which both suites run. [First-run setup](../deployment.md#first-run-setup) |
| Sign-in identity (OIDC, LDAP) | `internal/identity/`, `internal/api/oidc*.go`, `internal/api/ldap.go`, `internal/api/admin/authentication*.go`, `internal/config/oidc*.go`, `internal/config/ldap*.go`, `internal/config/authentication_*.go`, `web/src/admin/pages/Authentication.tsx`, `web/src/lib/identityAuth.ts` | adjacent Go tests; `web/e2e/oidc-account.spec.ts`, `web/e2e/ldap-authentication.spec.ts`, `web/e2e/system-authentication.spec.ts`; provider fixtures in `testground/oidc-casdoor/` and `testground/ldap/` | ADR-0007, [OIDC](../oidc.md), [LDAP](../ldap.md) |
| Backup and restore | `internal/backup/`, `internal/cli/backup.go` | `internal/backup/*_test.go`, `internal/cli/backup_test.go` | [Database and backups](../compatibility.md#database-and-backups) |
| HTTPS from certificate files | `internal/servetls/` (files, renewal, state; HTTP and HTTPS on one port), `internal/config/paths.go` (`HTTPSFiles`), the `https` field of the dashboard, `httpsAttention` in `web/src/lib/overviewCockpit.ts` | `internal/servetls/*_test.go`, `internal/server/https_test.go`, `web/unit/overviewAttention.test.ts` | [HTTPS from certificate files](../deployment.md#https-from-certificate-files) |
| Notice of clients from public networks | `internal/exposure/` (classification, record, log line, acknowledgement), `internal/api/admin/public_clients.go`, the `public_clients` field of the dashboard, `web/src/admin/components/PublicClientsNotice.tsx`, `web/src/admin/components/PublicClientsSettings.tsx` | `internal/exposure/*_test.go`, `internal/api/public_clients_routes_test.go`, `web/unit/overviewCockpit.test.ts`, `web/e2e/admin-public-clients.spec.ts` | [Instances reachable from the internet](../deployment.md#instances-reachable-from-the-internet), Admin authority guide |
| Audit and access logs | `internal/audit/`, `internal/accesslog/`, `internal/api/admin/audit*.go`, `internal/api/admin/logs.go`, `internal/cli/audit.go`, `web/src/admin/pages/AuditLogs.tsx`, `web/src/admin/pages/AccessLogs.tsx` | adjacent Go tests, `internal/cli/audit_test.go`, `web/e2e/admin-audit-integrity.spec.ts`, `web/e2e/admin-siem-exporters.spec.ts`, `web/e2e/admin-log-workspace-state.spec.ts` | ADR-0002, [SIEM audit routing](../siem-audit-routing.md) |
| Agent-facing surfaces (discover, prompts, MCP, `init-agent`) | `internal/api/public/discover.go`, `internal/api/public/integration_prompt.go`, `internal/api/public/mcp.go`, `internal/prompts/`, `internal/cli/initagent.go`, `internal/cli/prompt.go`, `web/src/public/quick-start/integrationPrompt.ts`, `web/src/public/quick-start/AIIntegration.tsx` | `internal/api/public/*_test.go`, `internal/prompts/*_test.go`, `internal/api/mcp_ssrf_test.go`, `internal/cli/initagent_test.go`, `internal/cli/prompt_test.go`, `web/unit/integrationPromptScopes.test.ts` | [AI coding agents](../deployment.md#ai-coding-agents) |
| Cascade: a node that fetches through a parent node | wire contract and pairing: `internal/cascade/`; parent side: `internal/relay/`; child side: `internal/upstream/peer_*.go`, `internal/upstream/registry_peers.go`, `internal/upstream/relay_*.go`; `internal/config/cascade*.go`, `internal/server/cascade.go`, `internal/api/admin/cascade*.go`, `internal/cli/cascade.go`, `web/src/admin/cascade/`, `web/src/admin/pages/Cascade.tsx` | adjacent Go tests, `web/e2e/admin-cascade.spec.ts` | ADR-0006, [cascade guide](../cascade.md) |
| Snapshot-only mode | `internal/snapshot/`, consulted by `internal/quarantine/checker.go`; `internal/api/admin/snapshots.go` | `internal/snapshot/*_test.go`, `internal/quarantine/snapshot_gate_test.go`, `web/e2e/admin-snapshots.spec.ts` | [Snapshot design](../specs/2026-10-06-freeze-snapshot.md) |
| Project records, SBOM, technical file | `internal/middleware/project.go` (what a project fetched), `internal/sbom/`, `internal/api/admin/projects.go`, `internal/api/admin/compliance.go`, `web/src/admin/pages/Projects.tsx` | `internal/sbom/*_test.go`, `internal/middleware/*_test.go`, `web/e2e/admin-projects-workspace.spec.ts` | [SBOM design](../specs/2026-04-17-sbom-generation.md) |
| Webhook notifications | `internal/notify/`; the events are connected in `internal/server/`; `internal/api/admin/webhook.go`, `web/src/admin/components/WebhookTab.tsx` | `internal/notify/*_test.go`, `web/e2e/admin-webhook.spec.ts` | none |
| Upstream updates (index refresh) and warmup | `internal/upstreamupdates/`, `internal/api/cache_index_refresh.go`, `internal/api/admin/upstream_updates.go`, `internal/api/admin/warmup.go`, `web/src/admin/pages/UpstreamUpdates.tsx` | adjacent Go tests, `internal/server/upstream_updates_integration_test.go`, `web/e2e/admin-upstream-updates-operator.spec.ts` | Admin authority guide |
| Database model/migration | `internal/db/` | migration and repository tests | relevant ADR |
| Supply-chain rule | `internal/quarantine/`, `internal/blocklist/`, `internal/tamper/`, `internal/rules/`, `internal/security/` | adjacent tests + tagged integration | PRODUCT, relevant ADR/spec |
| Compiler cache | `internal/compilecache/`, `internal/api/ccache.go`, `internal/api/sccache.go`, `internal/api/compile_cache_transport.go` (shared by both) | `internal/compilecache/*_test.go`, `internal/api/*cache_test.go`, `internal/api/compile_cache_transport_test.go` | compiler-cache guide |
| Web app shell, session, sign-in gating, top bar | `web/src/app/` (shell, route tree, `RequireSignIn`), `web/src/lib/session.ts`, `web/src/admin/routes.ts` (manifest and `access` levels), `web/src/admin/components/adminNavSections.ts`, `web/src/admin/components/MainLayout.tsx` | `web/unit/session.test.ts`, `web/unit/navSections.test.ts`, `web/e2e/session-views.spec.ts`, `web/e2e/admin-shell.spec.ts`, `web/e2e/route-boundary.spec.ts`, `web/e2e/routing-resilience.spec.ts` | ADR-0013, [web/AGENTS.md](../../web/AGENTS.md) |
| Public pages (Quick Start, Status) | `web/src/public/`; the signed-in verify step in `web/src/public/quick-start/verify/` | `web/e2e/quickstart-*.spec.ts`, `web/e2e/status-page.spec.ts` | [web/AGENTS.md](../../web/AGENTS.md) |
| Management workspaces | `web/src/admin/` | closest Admin Playwright spec; pure logic in `web/unit/` | [web/AGENTS.md](../../web/AGENTS.md), Admin authority guide |
| Shared UI primitive/theme | `web/src/components/ui/`, `web/src/components/`, `web/src/index.css` (the single `:root` token set) | focused browser/accessibility tests | [web/AGENTS.md](../../web/AGENTS.md), [component ownership](frontend-components.md) |
| Release/build pipeline | `.github/workflows/`, `.goreleaser.yaml`, `Dockerfile`, scripts | `scripts/test-*.sh` | release verification guide |
| Real client behavior | `testground/docker-<ecosystem>/` | `make test-docker-<ecosystem>` | testground README |

## Adding or changing an ecosystem

Start from the catalog entry in `internal/ecosystem/catalog.go`. Routing, setup
validation, the written configuration, and Upstream bootstrap range over it.
The lists below are kept by hand, so account for every affected interface:

1. Protocol handler, cache keys, rewrites, declared digests, and Upstream
   behavior: `internal/adapter/<ecosystem>/`, bound to the catalog entry in
   `internal/server/ecosystem_adapters.go`. Cache kinds (metadata or artifact)
   and freshness classes (immutable or revalidated) are both classified by
   `packagekey.Classify` in `internal/adapter/packagekey/freshness.go`, package
   names, versions and package files are read from cache keys in
   `internal/adapter/packagekey/extract.go` and `classify.go`, an index key is
   mapped back to its public route for a refresh in
   `internal/cacheindex/standard.go`, and the catalog entry's `ReleaseAge`
   states which release-age evidence the adapter supplies.
2. Root and project-scoped routing where applicable: both follow the catalog
   entry's `Route`. The development proxy keeps its own prefix list in
   `web/vite.config.ts`.
3. Config/bootstrap and runtime discovery: the `Config` field in
   `internal/config/config.go`, its entry in `standardAdapterConfigs` in
   `internal/config/upstream_declarations.go`, the built-in Upstreams in
   `internal/ecosystem/defaults.go` (then `make generate` for the setup
   wizard), the catalog's `ProbePath` in `internal/ecosystem/catalog.go`, the
   example section in `config.example.toml`, and the purpose text in
   `internal/api/public/discover.go`. An instance that already stores
   Upstreams turns a new ecosystem on only when `config.toml` lists
   `<ecosystem>.upstreams` or sets `builtin_upstreams = true`
   (`internal/upstream/bootstrap.go`).
4. Quick Start configuration data and both locales:
   `web/src/lib/ecosystemData.ts`, `web/src/i18n/zh.ts`, and
   `web/src/i18n/en.ts`. `make generate` writes the ecosystem ids and
   capabilities to `web/src/lib/generated/ecosystemCatalog.ts`; the display
   labels and order in `web/src/admin/operatorEcosystems.ts` and the ids in
   `web/src/lib/ecosystemTypes.ts` are written by hand. Setup defaults are in
   `web/src/setup/defaults.ts`.
5. Adjacent Go tests, mock-upstream integration, and a real-client fixture:
   `testground/docker-<ecosystem>/Dockerfile`, added to `TEST_DOCKER_ALL_ECOS`
   in the `Makefile` and to the same list in `scripts/test-makefile.sh`.

Add a row for the new ecosystem to `cacheKeySamples` in
`internal/ecosystem/coverage_test.go` and run `go test ./internal/ecosystem`.
It fails and names the list when the cache-kind, package-key, index-refresh,
discover, or config-section list misses a catalog entry.
`node scripts/test-vite-proxy-routes.mjs` does the same for the Vite prefix
list, and `web/unit/catalogTranslations.test.ts` for the Quick Start catalog's
translation keys. `npm --prefix web run type-check` fails when
`operatorEcosystems.ts` or `ecosystemTypes.ts` misses a catalog id. Nothing
checks that the Quick Start catalog in `ecosystemData.ts` has an entry for each
one. Other per-ecosystem switches exist (provenance wiring, package rules,
SBOM, agent prompts): search for the name of an ecosystem with the same
protocol shape.

Passthrough, metadata-rewriting, signed-artifact, Docker OCI, and Hugging Face
adapters have materially different constraints. Choose a reference with the
same protocol shape rather than the shortest implementation.

## Before declaring a change complete

- Confirm the changed behavior has one owning module and one clear interface.
- Remove obsolete tests or docs that the new interface replaces.
- Update current guides only when a stable contract changed; do not rewrite a
  historical spec to pretend it predicted the final implementation.
- Run the smallest focused test, then the matching row in the
  [testing guide](testing.md).
