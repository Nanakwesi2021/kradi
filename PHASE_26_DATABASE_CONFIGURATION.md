# PHASE 26: PRODUCTION INFRASTRUCTURE & ENVIRONMENT CONFIGURATION
## MANAGED POSTGRESQL DATABASE CONFIGURATION SPECIFICATION

**Target Engine:** Managed PostgreSQL 16 (RDS / Supabase / Neon / OVHcloud)  
**Target Market:** Morocco  
**Database Name:** `kredi_production`  
**Status:** Production Database Hardening Specification  

---

## 1. Engine & Version Requirements

- **Supported Versions:** PostgreSQL 15.6+ or PostgreSQL 16.2+ (Recommended: **PostgreSQL 16.15** matching test baselines).
- **Required Extensions:**
  ```sql
  CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
  CREATE EXTENSION IF NOT EXISTS "pg_trgm";
  ```
- **Encoding & Collation:**
  - Character Set: `UTF8`
  - Collation: `en_US.UTF-8` or `C.UTF-8` (mandatory for multi-lingual Arabic, French, and English text storage).
- **Storage Configuration:**
  - Initial Storage: 100 GB GP3 SSD.
  - Storage Autoscaling: Enabled up to 1,000 GB with threshold alert at 80% capacity.
  - Encryption at Rest: AES-256 via managed Cloud KMS key.

---

## 2. Least-Privilege Role Separation & Access Controls

To protect financial data, KREDI enforces strict separation of database roles. **The routine application runtime is never granted superuser or DDL modification privileges.**

### 2.1 Role Definitions
```sql
-- 1. Migration Role (Used strictly by scripts/migrate.ts in CI/CD)
CREATE ROLE kredi_migrator WITH LOGIN PASSWORD '<secure-migrator-password>';
GRANT CONNECT ON DATABASE kredi_production TO kredi_migrator;
GRANT USAGE, CREATE ON SCHEMA public TO kredi_migrator;
GRANT USAGE, CREATE ON SCHEMA drizzle TO kredi_migrator;

-- 2. Application Runtime Role (Used by Next.js app instances)
CREATE ROLE kredi_app WITH LOGIN PASSWORD '<secure-app-password>';
GRANT CONNECT ON DATABASE kredi_production TO kredi_app;
GRANT USAGE ON SCHEMA public TO kredi_app;

-- Grant DML only (SELECT, INSERT, UPDATE, DELETE) on existing & future tables
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO kredi_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO kredi_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO kredi_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO kredi_app;

-- Revoke all DDL permissions from the runtime application
REVOKE CREATE, DROP, ALTER, TRUNCATE ON SCHEMA public FROM kredi_app;
```

---

## 3. Network Isolation & Connection Security

- **Network Placement:** Database instances are deployed inside private, isolated database subnets with **zero public IP assignment**.
- **Security Group Inbound Rules:**
  - Port `5432` ingress allowed exclusively from:
    1. Application Container Security Group (`sg-kredi-app`).
    2. CI/CD Bastion Host / VPN Security Group (`sg-kredi-bastion`).
- **TLS / SSL Enforcement:**
  - `sslmode=require` (or `verify-full`) mandatory on all connection strings.
  - PostgreSQL parameter `ssl = on`.
  - Non-TLS connections are rejected at the network handshake.

---

## 4. Connection Pooling & Resource Tuning

KREDI uses an external connection pooler (**PgBouncer** in transaction pooling mode) paired with node-postgres client-side pool limits:

### 4.1 PostgreSQL Parameter Tuning (`postgresql.conf`):
```ini
# Memory & Cache
shared_buffers = 2GB              # 25% of 8GB instance RAM
effective_cache_size = 6GB        # 75% of instance RAM
work_mem = 16MB                   # Per-operation sort memory
maintenance_work_mem = 256MB      # Index creation & vacuum

# Connections & Timeouts
max_connections = 200
statement_timeout = 15000         # 15s hard query timeout (matches KREDI_DB_STATEMENT_TIMEOUT_MS)
idle_in_transaction_session_timeout = 30000 # 30s timeout on abandoned transactions
lock_timeout = 5000               # 5s timeout on lock acquisition

# WAL & Durability
wal_level = replica
archive_mode = on
checkpoint_timeout = 15min
max_wal_size = 4GB
min_wal_size = 512MB
```

### 4.2 Application Pool Knobs:
```bash
# Per-container instance pool limit (Total instances = 5 × 10 = 50 connections << 200 max)
KREDI_DB_POOL_MAX=10
KREDI_DB_STATEMENT_TIMEOUT_MS=15000
```

---

## 5. Automated Backups & Point-in-Time Recovery (PITR)

1. **Automated Daily Snapshots:**
   - Schedule: Daily at 02:00 UTC (03:00 Morocco time).
   - Retention: 30 days rolling retention window.
   - Storage: Cross-region encrypted cold storage.
2. **Continuous WAL Archiving (PITR):**
   - RPO (Recovery Point Objective): $\le 5$ minutes.
   - RTO (Recovery Time Objective): $\le 30$ minutes.
3. **Automated Weekly Restoration Drills:**
   - Tested automatically against isolated staging environments using `scripts/dr-drill.sh`.
