# Dashboard query plan pass

The dashboard reads events, deliveries, endpoints, and analytics through the
tenant-scoped API services. This pass is deliberately read-only: it does not
change the schema or add optional composite tenant foreign keys without an
approved migration decision.

Run the following against a representative database after migrations and with
the same date range used by the dashboard. `EXPLAIN (ANALYZE, BUFFERS)` must be
run in a non-production session or during an approved low-traffic window.

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*)
FROM events
WHERE organization_id = '<org-uuid>'
  AND created_at >= '<from>'
  AND created_at <= '<to>';

EXPLAIN (ANALYZE, BUFFERS)
SELECT status, count(*)
FROM deliveries
WHERE organization_id = '<org-uuid>'
  AND created_at >= '<from>'
  AND created_at <= '<to>'
GROUP BY status;

EXPLAIN (ANALYZE, BUFFERS)
SELECT e.created_at, d.created_at, d.status
FROM events e
JOIN deliveries d ON d.event_id = e.id
WHERE e.organization_id = '<org-uuid>'
  AND e.created_at >= '<from>'
  AND e.created_at <= '<to>';

EXPLAIN (ANALYZE, BUFFERS)
SELECT d.endpoint_id, d.status, count(*)
FROM deliveries d
WHERE d.organization_id = '<org-uuid>'
GROUP BY d.endpoint_id, d.status;
```

The first two queries use the existing `(organization_id, created_at)` and
`(organization_id, status, created_at)` indexes. The endpoint health query also
has the existing `(endpoint_id, created_at)` index; PostgreSQL may choose the
tenant/status index when the tenant predicate is more selective. Record the
actual plan and timing with the capacity/runbook evidence when tuning a real
deployment; this document does not claim a performance number by inspection.
