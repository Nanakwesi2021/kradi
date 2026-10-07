# KREDI Phase 21: Marketplace Commission Architecture & Settlement Readiness

## 1. Overview & Business Model

To sustain ecosystem operations, KREDI calculates a platform commission on marketplace transactions completed between merchants and approved providers.

Key attributes of the commission architecture:
- **Reproducible**: Every calculation records the exact rate in basis points (1 bps = 0.01%), rule version, and timestamp.
- **Immutable**: Once computed, a commission record is never mutated retroactively.
- **Versioned**: Rate rules are versioned (`rule_version = 'v1_standard'`), enabling transparent auditing and future contract adjustments without rewriting historical ledgers.
- **Settlement-Ready**: Prepares structured settlement references for Phase 17 provider disbursement batches without directly mutating bank accounts or balances.

---

## 2. Commission Calculation Engine

Implemented in `src/server/marketplace/commission.ts`:

```typescript
export async function calculateOrderCommission(params: {
  orderId: string;
  rateBps?: number;
}): Promise<MarketplaceCommission> {
  // 1. Idempotency Check: Return existing record if already calculated
  const existing = await db.query.marketplaceCommissions.findFirst({
    where: eq(marketplaceCommissions.orderId, params.orderId),
  });
  if (existing) return existing;

  // 2. Fetch Completed Order
  const order = await getOrderById(params.orderId);
  if (order.status !== 'completed') {
    throw new Error('Commission can only be calculated on completed marketplace orders');
  }

  // 3. Deterministic Integer Math (in Centimes / Minor Units)
  const rateBps = params.rateBps ?? 250; // Default: 2.50%
  const commissionMinor = Math.round((order.totalMinor * rateBps) / 10000);

  // 4. Persist Immutable Record
  const [record] = await db.insert(marketplaceCommissions).values({
    id: `mp_comm_${generateUlid()}`,
    orderId: order.id,
    providerId: order.providerId,
    orderTotalMinor: order.totalMinor,
    rateBps,
    commissionMinor,
    currency: order.currency,
    ruleVersion: 'v1_standard',
    status: 'eligible',
  }).returning();

  return record;
}
```

---

## 3. Financial Invariants & Settlement Lifecycle

```
[Order Completed]
       │
       ▼
[Commission Calculated] ──► Status: ELIGIBLE
       │
       ▼
[Settlement Batch Generation] (Phase 17 B2B Settlement Engine)
       │
       ▼
[Authoritative Bank Transfer / Wallet Payout]
       │
       ▼
[Status Updated: SETTLED] ──► References settlement batch ULID
```

- **Zero Direct Ledger Mutation**: The commission service does not manipulate balances directly.
- **Idempotency Guarantee**: Successive invocations for the same `orderId` return the identical historical record without creating duplicate fees or recalculating at a new rate.
- Tested and verified in `tests/phase21/commission.test.ts`.
