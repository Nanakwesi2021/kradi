# KREDI Phase 21: Provider Architecture & Lifecycle

## 1. Provider Roles & Categorization

Marketplace providers in KREDI represent vetted commercial ecosystem partners. They fall into distinct functional categories:
1. **Suppliers**: Wholesale FMCG, produce, beverage distributors, raw materials.
2. **Distributors**: Multi-brand regional supply networks.
3. **Logistics Providers**: Last-mile courier services, regional freight, inter-city delivery.
4. **POS & Hardware Partners**: Thermal receipt printers, barcode scanners, payment terminals.
5. **Business Services**: Licensed Moroccan accounting firms (*Fiduciaires*), tax advisors, legal counsels, equipment maintenance technicians.

---

## 2. Finite State Machine & Verification Lifecycle

```
       [Merchant Apply]
              │
              ▼
         ┌─────────┐
         │ APPLIED │
         └────┬────┘
              │ (Admin triage)
              ▼
      ┌───────────────┐
      │ UNDER_REVIEW  │
      └───────┬───────┘
              │ (Admin verify KYC & Moroccan ICE/RC)
              ▼
        ┌───────────┐
        │ VERIFIED  │
        └─────┬─────┘
              │ (Provider activates profile)
              ▼
         ┌────────┐
    ┌───►│ ACTIVE │◄────┐
    │    └───┬────┘     │
(Reactivate) │      (Reinstate)
    │        ▼          │
    │  ┌───────────┐    │
    └──┤ SUSPENDED ├────┘
       └─────┬─────┘
             │ (Severe breach / fraudulent action)
             ▼
        ┌─────────┐
        │ REVOKED │ (Terminal)
        └─────────┘
```

### State Definitions & Invariants

| State | Public Discovery | Can Quote / Sell | Verification Flag | Allowed Transitions |
|---|---|---|---|---|
| `APPLIED` | Hidden | No | `false` | `UNDER_REVIEW`, `VERIFIED`, `REVOKED` |
| `UNDER_REVIEW` | Hidden | No | `false` | `VERIFIED`, `REVOKED` |
| `VERIFIED` | Hidden (Pending Activation) | No | `true` | `ACTIVE`, `SUSPENDED`, `REVOKED` |
| `ACTIVE` | **Visible** | **Yes** | `true` | `SUSPENDED`, `REVOKED` |
| `SUSPENDED` | Hidden | Frozen | `false` | `ACTIVE`, `REVOKED` |
| `REVOKED` | Hidden | Terminated | `false` | None (Terminal) |

---

## 3. Moroccan Legal & Compliance Validation

Moroccan commercial compliance requires explicit validation of identity credentials before any provider can be granted `VERIFIED` status:
- **ICE (Identifiant Commun de l'Entreprise)**: 15-digit unified company identification code. Checked for uniqueness and format.
- **RC (Registre du Commerce)**: Commercial court registry record.
- **IF / Tax ID (Identifiant Fiscal)**: Moroccan direct tax authority registration.
- **Operating Regions**: Explicit registration of supported regions among the 12 Moroccan administrative regions (e.g. *Casablanca-Settat*, *Tanger-Tétouan-Al Hoceïma*, *Fès-Meknès*).

---

## 4. Verification Audit Trail

Every transition of a provider's lifecycle is permanently recorded in `marketplace_provider_verifications`:
- Timestamp (`created_at`)
- Transition edge (`from_status` → `to_status`)
- Administrator actor ID (`verified_by_user_id`)
- Human review notes & rationale
- Attached document hash references

**No Fake Badges**: A provider is never surfaced with a "Verified" badge in the merchant UI unless `is_verified == true` and their current state is `ACTIVE`. This is validated both at the database level and through integration tests (`tests/phase21/security-isolation.test.ts`).
