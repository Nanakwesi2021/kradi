# KREDI Morocco — Product Experimentation & Safety Policy (Phase 11)

## 1. Safety Philosophy & Non-Negotiable Invariants (§30, §31, §61)

A/B testing is a tool for optimizing customer comprehension and merchant conversion. It **must never compromise financial correctness or security**.

### The Non-Negotiable Experimentation Invariant:
```
[Prohibited Domains — NEVER Subject to Experiments]
❌ Ledger calculation rules
❌ Credit limits & balances
❌ Transaction amounts & monetary values
❌ Authentication & authorization logic
❌ Tenant isolation barriers
❌ Payment settlement verification
```

Any attempt to register an experiment outside the explicit whitelist throws an immediate fatal exception:
`AppError("VALIDATION", { message: "Experimentation domain violates safety invariant" })`

---

## 2. Permitted Experimentation Domains (§31)

Experiments are strictly constrained to:
- `onboarding_copy`: Multilingual wording and micro-copy in Arabic, French, and Darija.
- `cta_placement`: Layout positioning of action buttons (e.g. "Add Customer" vs "Scan QR").
- `educational_content`: Onboarding tip cards and video tutorials.
- `pricing_presentation`: Visual formatting of tier comparisons (monthly vs annual billing toggle).
- `non_critical_ui`: Color accents, illustrations, and empty-state placeholders.

---

## 3. Deterministic Hash-Based Allocation (§30)

Experiment variant allocation uses the deterministic **DJB2 hashing algorithm**:

$$\text{hash} = \text{DJB2}(\text{experimentKey} + ":" + \text{entityId}) \pmod{100}$$

### Benefits:
- **Zero Client Latency**: Evaluated instantly without extra database hops once cached.
- **Consistent Merchant Experience**: A merchant allocated to Variant B will consistently see Variant B across sessions and devices.
- **Auditable Record**: Stored in `experiment_allocations` for post-experiment causal analysis.
