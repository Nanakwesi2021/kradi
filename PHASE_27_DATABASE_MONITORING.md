# KREDI MOROCCO — PHASE 27: MANAGED POSTGRESQL MONITORING & RUNTIME HEALTH

**Target Market:** Morocco  
**Execution Platform:** Antigravity / PostgreSQL 16  
**Document Identifier:** `PHASE_27_DATABASE_MONITORING.md`  

---

## 1. Executive Summary & Telemetry Architecture

KREDI's operational durability depends entirely on the stability, performance, and integrity of its primary managed PostgreSQL 16 cluster. This document specifies the complete database observability model, key telemetry thresholds, query optimization boundaries, and incident response procedures for database degradation.

> [!CAUTION]
> **Zero Destructive Remediation:** Automated scripts must never drop tables, kill entire connection pools indiscriminately, or execute unvetted vacuum/reindex commands during peak trading hours. Database remediation must follow documented, operator-guided steps.

---

## 2. Key Database Telemetry & Metric Thresholds

| Telemetry Metric | Measurement Source | Target Baseline | Warning Threshold (P2) | Critical Alert (P1) | Automated Action / Operator Runbook |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Database Availability** | `/api/health/ready` probe | $100\%$ uptime | Single probe timeout $> 2\text{ s}$ | 2 consecutive failed probes | Ingress isolates instance; PagerDuty pages on-call DBA. |
| **Active Connection Count** | `pg_stat_activity` | $< 40$ connections | $> 70\%$ of `max_connections` | $> 85\%$ of `max_connections` | Alert SRE; inspect connection leaks; enable aggressive idle pooling. |
| **Connection Pool Saturation** | `pg-pool` driver pool gauge | $\le 50\%$ in use | $> 70\%$ pool utilized | $> 90\%$ pool utilized | Queue incoming requests; scale backend container pool if CPU permits. |
| **Slow Query Rate** | `pg_stat_statements` | p95 $\le 15\text{ ms}$ | $> 5$ queries/min $> 500\text{ ms}$ | Any query $> 2000\text{ ms}$ | Log query text and plan; inspect index coverage; alert engineering. |
| **Lock Contention / Waiters**| `pg_locks` join `pg_stat_activity`| 0 waiting locks | 1 transaction waiting $> 2\text{ s}$ | Any transaction waiting $> 10\text{ s}$ | Identify blocking PID via `pg_blocking_pids()`; terminate blocking session if idle. |
| **Deadlock Occurrences** | `pg_stat_database.deadlocks` | 0 deadlocks | $\ge 1$ deadlock in 1 hour | $\ge 5$ deadlocks in 10 mins | Review transaction ordering across ledger and payment updates. |
| **Long-Running Transactions**| `pg_stat_activity.xact_start` | $\le 100\text{ ms}$ | Active xact $> 15\text{ seconds}$ | Active xact $> 60\text{ seconds}$ | Alert DBA; inspect stuck uncommitted transactions; terminate via `pg_cancel_backend()`. |
| **Disk Storage Utilization** | Cloud Provider Volume Metrics | $< 50\%$ disk used | $> 75\%$ disk capacity | $> 85\%$ disk capacity | Provision auto-expansion on EBS/gp3 volume; purge old audit/job runs $> 90\text{ days}$. |
| **WAL Archiving Lag (RPO)** | `pg_stat_archiver` | $0\text{ seconds}$ lag | Archiving delayed $> 5\text{ mins}$ | Archiving failed $> 15\text{ mins}$ | Verify S3/R2 backup bucket permissions; inspect network egress bandwidth. |
| **Replication Lag (Read Standby)**| `pg_stat_replication` | $\le 10\text{ ms}$ | Lag $> 500\text{ ms}$ | Lag $> 5000\text{ ms}$ | Route read-only queries away from lagging replica; inspect disk I/O. |
| **Table & Index Bloat** | `pgstattuple` extension | $< 15\%$ dead tuples | $> 30\%$ dead tuples | $> 50\%$ dead tuples | Schedule autovacuum freeze during nightly maintenance window (02:00 UTC). |

---

## 3. High-Contention Diagnostic Queries

Operators investigating database degradation utilize the following standard non-destructive diagnostic queries:

### 3.1 Identify Blocking & Waiting Transactions
```sql
SELECT
  blocked_locks.pid     AS blocked_pid,
  blocked_activity.usename  AS blocked_user,
  blocking_locks.pid    AS blocking_pid,
  blocking_activity.usename AS blocking_user,
  blocked_activity.query    AS blocked_statement,
  blocking_activity.query   AS blocking_statement,
  now() - blocked_activity.query_start AS duration
FROM pg_catalog.pg_locks blocked_locks
JOIN pg_catalog.pg_stat_activity blocked_activity ON blocked_activity.pid = blocked_locks.pid
JOIN pg_catalog.pg_locks blocking_locks 
  ON blocking_locks.locktype = blocked_locks.locktype
  AND blocking_locks.database IS NOT DISTINCT FROM blocked_locks.database
  AND blocking_locks.relation IS NOT DISTINCT FROM blocked_locks.relation
  AND blocking_locks.page IS NOT DISTINCT FROM blocked_locks.page
  AND blocking_locks.tuple IS NOT DISTINCT FROM blocked_locks.tuple
  AND blocking_locks.virtualxid IS NOT DISTINCT FROM blocked_locks.virtualxid
  AND blocking_locks.transactionid IS NOT DISTINCT FROM blocked_locks.transactionid
  AND blocking_locks.classid IS NOT DISTINCT FROM blocked_locks.classid
  AND blocking_locks.objid IS NOT DISTINCT FROM blocked_locks.objid
  AND blocking_locks.objsubid IS NOT DISTINCT FROM blocked_locks.objsubid
  AND blocking_locks.pid != blocked_locks.pid
JOIN pg_catalog.pg_stat_activity blocking_activity ON blocking_activity.pid = blocking_locks.pid
WHERE NOT blocked_locks.granted;
```

### 3.2 Terminating a Stuck Blocking Transaction Safely
```sql
-- Step 1: Attempt graceful cancellation
SELECT pg_cancel_backend(<blocking_pid>);

-- Step 2: Force termination only if query remains hung after 10 seconds
SELECT pg_terminate_backend(<blocking_pid>);
```

---

## 4. Connection Pool Governance & Sizing

To prevent connection exhaustion (`FATAL: remaining connection slots are reserved for non-replication superuser connections`):

1. **Max Pool Formula:**
   $$\text{App Max Pool} = \frac{\text{PostgreSQL max\_connections} - \text{Reserved (15)}}{\text{Container Replicas (Max Scale)}}$$
2. **Current Configuration:**
   - PostgreSQL `max_connections`: 100
   - Reserved for maintenance/superusers: 15
   - Max container instances: 4
   - `KREDI_DB_POOL_MAX` per container: **20 connections**
   - Total peak application pool: $4 \times 20 = 80\text{ connections}$ ($\le 85$, safely below limit).
3. **Connection Pooling Parameters:**
   - `idleTimeoutMillis`: 30,000 (30 seconds)
   - `connectionTimeoutMillis`: 5,000 (5 seconds fast fail)
   - `statement_timeout`: 15,000 (15 seconds hard execution ceiling)
