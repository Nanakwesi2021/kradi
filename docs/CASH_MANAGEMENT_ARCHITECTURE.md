# Cash management architecture (Phase 20 §37–§39)

Separate domain (`src/server/commerce/cash.ts`). It records what happened in the drawer; it moves no money and touches no customer balance.

- **Register** (`cash_registers`): a drawer of one shop.
- **Session** (`cash_sessions`): one opening on a register (at most one open per register, unique index): opening float, opener; closing count, expected, variance, closer; review status.
- **Movements** (`cash_movements`, immutable, idempotent per session and operation id): `sale` (from checkout when a session is chosen), `refund` (returns), `add`, `remove` (reason required).

```
expected = opening float + cash sales + cash added − cash removed − cash refunds
variance = counted − expected            (DB CHECK on close)
```

Nothing corrects the variance. A variance with |variance| ≥ `cash_variance_review_minor` (platform 50 MAD; organization/shop may lower it) sets `review_status = required`; a manager (`cash.review`) other than the closer marks it reviewed with a note; the figures never change. Closed sessions accept no movement.

Cashier controls (§39): cashier identity on every movement and on open/close; the session is the shift (no separate shift model — staff shifts beyond the drawer: NOT BUILT; biometric features: not built, by instruction).

VERIFIED: expected 180 MAD (200 float + 30 sales − 50 removed), counted 120 → variance −60 → review required; the closer cannot review; another drawer's session is NOT_FOUND to another organization; movements after close refused.
