# KREDI Phase 21: Marketplace Security Model & IDOR Defense

## 1. Multi-Tenant Isolation & Zero Trust

In Phase 21, the marketplace domain operates under a strict Zero Trust model across merchants, providers, and administrative actors:

1. **Merchant-to-Merchant Isolation**:
   - A merchant can only inspect, query, or accept quotes intended specifically for their `merchantId` and `shopId`.
   - Cross-merchant IDOR attempts against `/api/m/marketplace/quotes/[id]` or `/orders/[id]` are rejected with `HTTP 403 Forbidden` or `HTTP 404 Not Found`.

2. **Provider-to-Provider Isolation**:
   - Providers can only view incoming RFQs, quotes, orders, and reviews directed to their own verified `providerId`.
   - A provider cannot price, accept, or alter quotes addressed to a competing provider.

3. **Public Catalog Boundary**:
   - Public marketplace browsing queries explicitly filter for `marketplaceProviders.status = 'active'` and `is_verified = true`.
   - Unverified (`applied`, `under_review`), `suspended`, or `revoked` providers are never exposed to merchants in catalog search results.

---

## 2. Insecure Direct Object Reference (IDOR) Hardening

All database queries in `src/server/marketplace/*` and corresponding API handlers enforce composite key or ownership scoping:

```typescript
// Example: Safe Quote Fetching (quotes.ts)
const quote = await db.query.marketplaceQuotes.findFirst({
  where: and(
    eq(marketplaceQuotes.id, quoteId),
    eq(marketplaceQuotes.merchantId, ctx.shop.merchantId) // Mandatory Tenant Scope
  ),
});
if (!quote) {
  throw new Error('Quote not found or unauthorized');
}
```

### Automated IDOR Verification Suite
The test suite `tests/phase21/security-isolation.test.ts` proves that:
1. Merchant B querying Merchant A's quote fails with authorization error.
2. Merchant B attempting to submit pricing for an RFQ between Merchant A and Provider A is blocked.
3. Merchant B attempting to view Merchant A's marketplace order is blocked.
4. An unverified provider's listings do not appear in catalog queries.

---

## 3. Administrative RBAC & Step-Up Controls

Administrative actions in the marketplace console require fine-grained permissions:
- `marketplace.view`: View providers, listings, orders, and platform metrics.
- `marketplace.verify`: Execute lifecycle transitions (`verify`, `suspend`, `revoke`) for providers.
- `marketplace.manage`: Manage platform commission rates and category taxonomies.
- `marketplace.dispute`: Formally adjudicate disputes and authorize refund workflows.

Elevated actions enforce step-up session verification through `assertAdminSession(actor)`, preventing privilege escalation or stale session misuse.

---

## 4. Privacy & Anti-Harvesting Guardrails

- **No Bulk Harvesting**: Endpoints paginate results and do not expose phone numbers, bank details, or internal customer credit limits to marketplace providers.
- **Provider Contact Concealment**: Contact details are shared only upon mutual commercial engagement (confirmed order or quote acceptance).
- **Anti-Review Manipulation**: Reviews require a confirmed, completed transaction. Multiple reviews for the same order are blocked by unique constraints (`UNIQUE (order_id)`).
