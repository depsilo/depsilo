# 0002 — Access log storage: pre-aggregated rollup tables, not a column store

## Context

`internal/db/AccessLog` is Depsilo's fastest-growing table: one row per proxy
request (11 fields, including strings such as `cache_key`, `package_name` and
`client_ip`). At 100K requests a day that is about 50 MB a day, growing
linearly to 18 GB a year. Every dashboard, bandwidth report and MCP statistics
endpoint aggregates it over a time window (COUNT/SUM/AVG with GROUP BY), so
SQLite scans every raw row in the window on each dashboard request.

The tension:

- **SQLite row storage**: each row takes about 256–1024 bytes, and repeated
  strings (`pypi`, Upstream names, IP addresses) get no dictionary encoding,
  which wastes disk.
- **Queries**: aggregations over fixed dimensions (adapter × hit × upstream ×
  package × date) scan the whole table every time.
- **Product constraint**: Depsilo's core promise is a ten-minute deployment of
  a single binary. Any approach that breaks the single-binary deployment (a
  CGO dependency, an external component) hurts the product's positioning.

## Decision

Add pre-aggregated (rollup) tables and a retention policy, **without changing
the storage engine**.

- Maintain three rollup tables incrementally: `access_log_hourly`,
  `access_log_daily` and `access_log_package_daily`.
- Write path: an asynchronous batching recorder aggregates in memory over a
  five-second window, then upserts into the hourly and package-daily tables.
- Background tasks: a daily compactor (hourly → daily) and retention (raw rows
  and old rollups).
- Query path: every dashboard, bandwidth, stats and MCP aggregation reads the
  rollups; the raw `AccessLog` serves only the recent access-log detail page.
- Raw `AccessLog` rows are kept for 7 days by default, rollups for 365 days.

The implementation is described in the
[2026-06-26 access-log rollup spec](../specs/2026-06-26-access-log-rollup.md).

## Alternatives considered

### A. Replace AccessLog with DuckDB (an embedded column store)

**For**: column storage with dictionary encoding compresses 10–20×, and
vectorized execution aggregates 5–10× faster.

**Rejected because**:

1. The `go-duckdb` driver needs CGO. Depsilo is a pure-Go single binary (the
   server uses the pure-Go SQLite driver `glebarez/sqlite` precisely for
   this). CGO would break the static `CGO_ENABLED=0` build and affect the
   Docker image size and the cross-compilation matrix.
2. The gain is marginal: 90% of the queries aggregate small data sets over
   fixed dimensions, and after the rollup a query reads tens to thousands of
   rows, where vectorized column execution brings little.
3. DuckDB handles frequent small writes poorly and would still need a batch
   buffer in front of it, so the rollup's write side would not go away, and a
   storage engine would be added on top.

### B. ClickHouse or TDengine (an external OLAP database)

**For**: 50–100× compression and very fast aggregation.

**Rejected because** it directly violates the current operating constraints
of a lightweight, single-instance, self-hosted service (see `PRODUCT.md`).
Depsilo's scale is far below where an external OLAP database pays off. If it
is ever needed, a new ADR should redefine deployment and data authority
rather than slip it in behind the existing interfaces.

### C. Cold archives in Parquet files (SQLite stays hot)

**For**: raw logs older than N days are archived as Parquet and can be queried
ad hoc with the DuckDB CLI, while the hot path stays on SQLite.

**Rejected because**:

- It is complex: an archive pipeline, Parquet schema maintenance, and an entry
  point for historical queries.
- It does not solve the core problem, slow queries; it only solves storage
  volume.
- It does not block the rollup approach. Once this ADR is implemented, a
  Parquet archive can follow as a later, optional feature.

### D. Row-store SQLite with indexes only, no rollup

**For**: no code changes; a few composite indexes let COUNT and SUM use an
index.

**Rejected because**:

- Indexes do not stop unbounded storage growth. 18 GB a year is a file-size
  problem, not a query problem.
- Complex multi-dimensional GROUP BY aggregations still scan the whole index,
  which stays slow over a 90-day range.
- High-cardinality strings such as client IP addresses are still stored over
  and over.

### E. Move to PostgreSQL with partitioned tables and BRIN indexes

**For**: time partitions with BRIN indexes work very well for time-series
data, and GORM and the existing SQL stay compatible.

**Rejected because**:

- It also breaks the single-binary deployment (PostgreSQL has to be
  operated).
- It is still a row store and does not remove the repeated strings.
- The project does not support PostgreSQL at all (`repository.go` supports
  only SQLite). SQLite should be done well first.

## Why three rollup tables, not one

`access_log_hourly`, `access_log_daily` and `access_log_package_daily`
instead of one table, because:

1. **Dimension explosion**: putting `package_name` into the hourly table could
   produce over a million rows a day in the worst case
   (`24 × 13 ecosystems × N packages × 2 hit × M upstreams`). A separate daily
   table for package granularity removes one multiplier.
2. **Query patterns are already separate**: top packages do not care about the
   Upstream, and the dashboard's "today" does not care about package names.
   Each table serves different queries, and each query reads only the fewest
   rows it needs.
3. **The daily table compacts the hourly one**: a 90-day query reads the daily
   table, at most `90 × 13 × 2 × M_upstreams`, a few thousand rows; the same
   query on the hourly table would read 24 times as many.

## Why UTC for the date column

- `db.Open` sets `NowFunc: func() time.Time { return time.Now().UTC() }`, so
  raw `AccessLog.CreatedAt` values are already UTC. The rollup follows suit
  for consistency.
- Consistency across time zones: operators who deploy in different regions do
  not see different boundaries for "today".
- Cost: users in Beijing see a "today" that is offset from server UTC by
  eight hours. Accepted for now; a server-side display time zone setting can
  follow.

## Consequences

**Benefits**:

- A year of storage drops from about 18 GB to at most about 400 MB.
- Dashboard aggregation goes from full table scans to index scans of tens of
  rows.
- Single-binary deployment, no external dependencies, pure Go, and an
  unchanged build chain.
- A new ecosystem needs no changes to the log write path (the
  `adapter.LogAccess` interface is unchanged).

**Costs**:

- The write path gains a layer of batching, in-memory aggregation and upserts,
  which adds complexity.
- Up to five seconds of events are held in memory, and a process crash loses
  that window. Access logs tolerate loss; **this trade-off is accepted**.
- Rewriting the aggregation SQL touches 5–7 handler files.
- Logs from the current, unflushed window lag behind in the rollups.
  `kpiSeries` (five-minute buckets) still reads the raw table to avoid this,
  and a five-second delay is acceptable for the dashboard's "today".

**New dependencies**: none. GORM's `clause.OnConflict` already supports
upserts on SQLite and PostgreSQL.

## Open questions

1. **PostgreSQL support**: the backfill SQL uses SQLite's `strftime`. If the
   project ever supports PostgreSQL, it needs a dialect branch, for example
   `internal/accesslog/sql_sqlite.go` and a future `sql_postgres.go`.
2. **Truncating top-N package names**: an extreme user may request tens of
   thousands of distinct package names a day. This design sets no limit;
   watch the row count of `access_log_package_daily` and switch to "keep the
   top N and merge the rest" if needed.
3. **The five-second flush interval** is configurable. High request rates may
   need 1 second and a larger batch size; the setting is exposed as
   `access_log.batch_interval`.

## Follow-ups

- Implementation spec:
  [2026-06-26-access-log-rollup.md](../specs/2026-06-26-access-log-rollup.md).
- Later ADRs, if needed:
  - if the package-name dimension explodes: top-N truncation for the package
    daily rollup;
  - if PostgreSQL support is added: a general dialect abstraction (not limited
    to the access log);
  - if long-tail historical queries are needed: a Parquet cold archive.
