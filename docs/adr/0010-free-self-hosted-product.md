# ADR-0010: The Self-Hosted Product Is Free Without Limits

**Status:** accepted
**Date:** 2026-12-07
**Supersedes:** [ADR-0009](0009-usage-limited-free-edition.md), the
entitlement boundary in Decision 3 of
[ADR-0005](0005-enforcement-first-until-1-0.md), and the entitlement bullet of
[ADR-0008](0008-dependency-cache-and-distribution.md).
**Companion documents:** [PRODUCT.md](../../PRODUCT.md),
[distribution guide](../distribution.md).

## Context

ADR-0009 made every feature free at a bounded scale: one project, transfer
bundle exports up to 500 MiB each and 5 GiB per UTC month, and a Pro license or
a 14-day trial to remove those limits. No license has been sold, and pricing,
packaging and support terms were never decided.

The self-hosted product is MIT-licensed open source. Its limits are terms that
an instance enforces on itself, and anyone who wants them gone can remove them
from the code; coding agents make that a short task. The limits therefore
mostly reach honest operators: a seed user evaluating offline delivery meets an
export refusal, a second project that cannot be created, a license page and a
trial clock. The owner wants adoption now, and may later charge for a hosted
(cloud) service, which is outside this repository's self-hosted scope.

## Decision

1. Every capability of the self-hosted product is free and unlimited: any
   number of projects, unmetered transfer bundle export, and no license key or
   trial.
2. The license, trial and entitlement code, the export allowance and its
   ledger, the project limit, the Admin License page and the `license_expiring`
   webhook event are removed. Schema v19 drops `license_storages`,
   `trial_records` and `distribution_exports`.
3. The `[license]` configuration section and `DEPSILO_LICENSE_KEY` are removed
   without a compatibility path: Depsilo has no users to migrate, so a
   configuration that still contains the section fails to load like any other
   unknown key.
4. A future paid offering, if there is one, is a separately operated hosted
   service. Reintroducing limits or paid features into the self-hosted product
   requires a new ADR.

## Consequences and alternatives

- `GET /admin/license/status` and the other license routes,
  `GET /admin/distribution/usage`, `depsilo distribution usage`, the projects
  list's `capabilities`, the `402` responses `PRO_REQUIRED`,
  `EXPORT_BUNDLE_LIMIT` and `EXPORT_MONTHLY_LIMIT`, and `make run-pro` are
  removed.
- The product and its documentation describe Depsilo as free. The landing
  page, maintained in a separate repository, must drop its pricing to match.
- Rejected: keeping the limits but raising them, because the friction and the
  ease of removing them stay the same. Rejected: keeping the license code
  dormant for later, because unused entitlement code and an Admin License page
  mislead operators and must still be maintained. Rejected: an open-core split
  with paid self-hosted features, because it contradicts the owner's direction
  and is equally easy to remove from MIT-licensed code.
