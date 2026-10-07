# Supplier architecture (Phase 20 §31)

- `suppliers` (organization scope): name (unique per organization, case-insensitive), reference, contact, phone, email, usual lead time, status.
- `supplier_products`: what a supplier sells us — supplier SKU (unique per supplier) and last agreed cost.
- Performance: the procurement report shows orders, received and late deliveries per supplier (late = received after `expected_at`).
- **Supplier money is not customer credit.** A purchase order carries `payment_status` (`unpaid | partial | paid`) recorded by the owner; KREDI does not pay suppliers, and nothing in procurement posts to the credit ledger (static test).
- Permissions: create/edit suppliers `purchase.create` (manager); list `purchase.receive` (staff, to receive deliveries).
- Isolation: another organization's supplier is NOT_FOUND (composite FKs, VERIFIED).
- Import: suppliers can be imported (CSV, preview, owner approval); existing names are reported as duplicates and never overwritten.
