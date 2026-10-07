import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { eq, and } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  users,
  merchants,
  shops,
  staffMembers,
  customers,
  customerAccounts,
  ledgerTransactions,
  payments,
  paymentAttempts,
  notifications,
  syncDevices,
  syncOperations,
  auditLogs,
  incidents,
  incidentEvents,
  supportCases,
  intelligenceAnomalies,
  sessions,
} from "@/server/db/schema";
import { foldName } from "@/lib/search";
import { newReference, sha256, randomToken } from "@/server/secret";

export const dynamic = "force-dynamic";

export async function POST() {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Forbidden in production" }, { status: 403 });
  }

  const db = await getDb();

  // 1. Get or create platform admin / owner user
  let [adminUser] = await db.select().from(users).where(eq(users.phone, "+212661234567")).limit(1);
  if (!adminUser) {
    [adminUser] = await db
      .insert(users)
      .values({
        phone: "+212661234567",
        name: "Admin Kredi",
        locale: "fr",
        status: "active",
      })
      .returning();
  }
  if (!adminUser) throw new Error("Could not initialize adminUser");

  // 2. Additional Users & Merchants
  const merchantsData = [
    {
      userPhone: "+212661998877",
      userName: "Ahmed Mansouri",
      businessName: "Superette Al Baraka",
      status: "active" as const,
      shopName: "Al Baraka Maârif",
      area: "Maârif, Casablanca",
    },
    {
      userPhone: "+212662887766",
      userName: "Rachid Benali",
      businessName: "Épicerie Atlas",
      status: "active" as const,
      shopName: "Atlas Agdal",
      area: "Agdal, Rabat",
    },
    {
      userPhone: "+212663776655",
      userName: "Mehdi Tazi",
      businessName: "Hanout Gueliz",
      status: "suspended" as const,
      statusReason: "Compliance documentation update required",
      shopName: "Gueliz Express",
      area: "Gueliz, Marrakech",
    },
    {
      userPhone: "+212664665544",
      userName: "Driss Fassi",
      businessName: "Alimentation Fès Medina",
      status: "restricted" as const,
      statusReason: "Overdue verification review",
      shopName: "Fès Medina",
      area: "Bab Boujloud, Fès",
    },
  ];

  const createdShops: { id: string; merchantId: string; name: string }[] = [];

  // Also include the existing shop if present
  const existingShops = await db.select().from(shops).limit(5);
  for (const s of existingShops) {
    createdShops.push({ id: s.id, merchantId: s.merchantId, name: s.name });
  }

  for (const m of merchantsData) {
    let [u] = await db.select().from(users).where(eq(users.phone, m.userPhone)).limit(1);
    if (!u) {
      [u] = await db.insert(users).values({ phone: m.userPhone, name: m.userName, locale: "fr", status: "active" }).returning();
    }
    if (!u) continue;
    let [merchant] = await db.select().from(merchants).where(eq(merchants.ownerUserId, u.id)).limit(1);
    if (!merchant) {
      [merchant] = await db
        .insert(merchants)
        .values({
          ownerUserId: u.id,
          businessName: m.businessName,
          status: m.status,
          statusReason: m.statusReason ?? null,
          statusChangedAt: m.status !== "active" ? new Date() : null,
        })
        .returning();
    }
    if (!merchant) continue;
    let [shop] = await db.select().from(shops).where(eq(shops.merchantId, merchant.id)).limit(1);
    if (!shop) {
      [shop] = await db
        .insert(shops)
        .values({
          merchantId: merchant.id,
          name: m.shopName,
          addressArea: m.area,
          status: m.status === "suspended" ? "suspended" : "active",
          defaultCreditLimitMinor: 50000,
          overdueAfterDays: 30,
          notifyCustomers: true,
        })
        .returning();

      if (shop) {
        await db.insert(staffMembers).values({
          shopId: shop.id,
          userId: u.id,
          role: "owner",
          displayName: m.userName,
        });
      }
    }
    if (!shop) continue;
    createdShops.push({ id: shop.id, merchantId: merchant.id, name: shop.name });
  }

  const primaryShop = createdShops[0]!;

  // 3. Customers and Ledger Transactions
  const customerList = [
    { name: "Fatima Zahra Idrissi", phone: "+212661112233", limit: 60000, credit: 32000, paid: 10000 },
    { name: "Youssef Berrada", phone: "+212662223344", limit: 50000, credit: 45000, paid: 5000 },
    { name: "Amina Alami", phone: "+212663334455", limit: 40000, credit: 38000, paid: 20000 },
    { name: "Tarik Chraibi", phone: "+212664445566", limit: 80000, credit: 62000, paid: 15000 },
    { name: "Salma Benjelloun", phone: "+212665556677", limit: 50000, credit: 28000, paid: 28000 },
    { name: "Karim El Amrani", phone: "+212666667788", limit: 30000, credit: 34000, paid: 0 },
    { name: "Hassan Touimi", phone: "+212667778899", limit: 50000, credit: 15000, paid: 15000 },
    { name: "Oumaima Kabbaj", phone: "+212668889900", limit: 45000, credit: 42000, paid: 12000 },
    { name: "Reda Chaoui", phone: "+212669990011", limit: 60000, credit: 55000, paid: 10000 },
    { name: "Zineb Filali", phone: "+212671112233", limit: 50000, credit: 24000, paid: 8000 },
    { name: "Mourad Slaoui", phone: "+212672223344", limit: 40000, credit: 18000, paid: 5000 },
    { name: "Kenza Tahiri", phone: "+212673334455", limit: 50000, credit: 49000, paid: 10000 },
  ];

  const now = new Date();
  const createdAccounts: { id: string; shopId: string; customerId: string }[] = [];

  for (let i = 0; i < customerList.length; i++) {
    const c = customerList[i]!;
    const targetShop = createdShops[i % createdShops.length]!;

    let [person] = await db.select().from(customers).where(eq(customers.phone, c.phone)).limit(1);
    if (!person) {
      [person] = await db.insert(customers).values({ phone: c.phone, preferredLocale: "fr" }).returning();
    }
    if (!person) continue;

    let [account] = await db
      .select()
      .from(customerAccounts)
      .where(and(eq(customerAccounts.shopId, targetShop.id), eq(customerAccounts.customerId, person.id)))
      .limit(1);

    if (!account) {
      const balance = c.credit - c.paid;
      account = await db.transaction(async (tx) => {
        const [acc] = await tx
          .insert(customerAccounts)
          .values({
            shopId: targetShop.id,
            customerId: person.id,
            displayName: c.name,
            nameSearch: foldName(c.name),
            creditLimitMinor: c.limit,
            balanceMinor: balance,
            lastPaymentAt: c.paid > 0 ? now : null,
            lastActivityAt: now,
            createdBy: adminUser.id,
          })
          .returning();
        if (!acc) throw new Error("Could not create customer account");

        let runningBal = 0;
        let seq = 1;

        if (c.credit > 0) {
          runningBal += c.credit;
          const creditRef = newReference("K");
          await tx.insert(ledgerTransactions).values({
            shopId: targetShop.id,
            accountId: acc.id,
            accountSeq: seq++,
            type: "credit",
            status: "posted",
            amountMinor: c.credit,
            effectMinor: c.credit,
            balanceAfterMinor: runningBal,
            currency: "MAD",
            reference: creditRef,
            note: "Achats alimentation générale",
            source: "merchant_app",
            clientOperationId: randomUUID(),
            createdBy: adminUser.id,
            clientRecordedAt: now,
            createdAt: now,
          });
        }

        if (c.paid > 0) {
          runningBal -= c.paid;
          const payRef = newReference("P");
          await tx.insert(ledgerTransactions).values({
            shopId: targetShop.id,
            accountId: acc.id,
            accountSeq: seq++,
            type: "payment",
            status: "posted",
            amountMinor: c.paid,
            effectMinor: -c.paid,
            balanceAfterMinor: runningBal,
            currency: "MAD",
            reference: payRef,
            paymentMethod: "cash",
            note: "Règlement espèces",
            source: "merchant_app",
            clientOperationId: randomUUID(),
            createdBy: adminUser.id,
            clientRecordedAt: now,
            createdAt: now,
          });
        }

        return acc;
      });
    }
    if (!account) continue;
    createdAccounts.push({ id: account.id, shopId: targetShop.id, customerId: person.id });
  }

  // 4. Online Payments
  const firstAcc = createdAccounts[0]!;
  const paymentSamples = [
    {
      amountMinor: 50000,
      status: "succeeded" as const,
      ledgerStatus: "posted",
      ref: "PAY-CMI-88219",
      updatedAt: now,
    },
    {
      amountMinor: 15000,
      status: "pending" as const,
      ledgerStatus: "not_posted",
      ref: "PAY-CMI-99412",
      updatedAt: now,
    },
    {
      amountMinor: 30000,
      status: "failed" as const,
      ledgerStatus: "not_posted",
      failureReason: "Carte refusée par la banque émettrice",
      ref: "PAY-CMI-33104",
      updatedAt: now,
    },
    {
      amountMinor: 25000,
      status: "succeeded" as const,
      ledgerStatus: "needs_review",
      reviewReason: "Montant reçu différent de l'ordre d'origine",
      ref: "PAY-CMI-10294",
      updatedAt: now,
    },
  ];

  for (const ps of paymentSamples) {
    const existing = await db.select().from(payments).where(eq(payments.providerReference, ps.ref)).limit(1);
    if (!existing.length) {
      const pid = randomUUID();
      await db.insert(payments).values({
        id: pid,
        shopId: firstAcc.shopId,
        accountId: firstAcc.id,
        provider: "sandbox",
        providerReference: ps.ref,
        amountMinor: ps.amountMinor,
        currency: "MAD",
        status: ps.status,
        idempotencyKey: randomUUID(),
        ledgerStatus: ps.ledgerStatus,
        reviewReason: ps.reviewReason ?? null,
        failureReason: ps.failureReason ?? null,
        initiatedBy: adminUser.id,
        expiresAt: new Date(Date.now() + 86400000),
        succeededAt: ps.status === "succeeded" ? now : null,
        createdAt: now,
        updatedAt: ps.updatedAt,
      });

      await db.insert(paymentAttempts).values({
        paymentId: pid,
        attemptNo: 1,
        provider: "sandbox",
        providerReference: ps.ref,
        status: ps.status,
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + 86400000),
      });
    }
  }

  // 5. Notifications
  const notifSamples = [
    { phone: "+212661112233", status: "delivered" as const, template: "credit_recorded" },
    { phone: "+212662223344", status: "delivered" as const, template: "payment_recorded" },
    { phone: "+212663334455", status: "delivered" as const, template: "credit_recorded" },
    { phone: "+212664445566", status: "sent" as const, template: "welcome" },
    { phone: "+212665556677", status: "failed" as const, lastError: "provider_network_timeout", template: "payment_recorded" },
  ];

  for (const ns of notifSamples) {
    await db.insert(notifications).values({
      shopId: primaryShop.id,
      recipientPhone: ns.phone,
      channel: "sms",
      template: ns.template,
      templateVersion: 1,
      locale: "fr",
      payload: { shopName: primaryShop.name, amount: "150.00" },
      status: ns.status,
      attempts: ns.status === "failed" ? 3 : 1,
      lastError: ns.lastError ?? null,
      createdAt: now,
      sentAt: now,
      deliveredAt: ns.status === "delivered" ? now : null,
    });
  }

  // 6. Sync Devices and Operations
  const existingDev = await db.select().from(syncDevices).limit(1);
  if (!existingDev.length) {
    const devId = randomUUID();
    await db.insert(syncDevices).values({
      id: devId,
      shopId: primaryShop.id,
      userId: adminUser.id,
      deviceId: "dev_samsung_a14_01",
      protocolVersion: 1,
      queueSize: 2,
      oldestPendingAt: now,
      lastSeenAt: now,
      appVersion: "0.20.0",
    });

    await db.insert(syncOperations).values({
      shopId: primaryShop.id,
      userId: adminUser.id,
      deviceId: "dev_samsung_a14_01",
      operationId: randomUUID(),
      kind: "credit",
      payloadHash: "hash_demo_sync_op_01",
      status: "applied",
      protocolVersion: 1,
      clientRecordedAt: now,
      lastReceivedAt: now,
      receiveCount: 1,
    });
  }

  // 7. Incidents
  const existingInc = await db.select().from(incidents).where(eq(incidents.reference, "INC-2026-001")).limit(1);
  if (!existingInc.length) {
    const [inc1] = await db
      .insert(incidents)
      .values({
        reference: "INC-2026-001",
        title: "SMS Gateway Latency Degradation",
        severity: "p2",
        status: "investigating",
        service: "notifications",
        impact: "Délai de réception des codes OTP et SMS commerçants supérieur à 45 secondes.",
        ownerId: adminUser.id,
        createdBy: adminUser.id,
        startedAt: now,
      })
      .returning();

    if (inc1) {
      await db.insert(incidentEvents).values({
        incidentId: inc1.id,
        kind: "created",
        actorUserId: adminUser.id,
        body: "Incident ouvert suite à la détection d'une latence accrue sur le provider SMS local.",
      });
    }

    await db.insert(incidents).values({
      reference: "INC-2026-002",
      title: "Intermittent Database Pool Saturation during Batch Reports",
      severity: "p3",
      status: "resolved",
      service: "database",
      impact: "Ralentissement temporaire des requêtes de reporting d'audit.",
      resolution: "Augmentation du pool de connexions et optimisation des index temporels.",
      ownerId: adminUser.id,
      createdBy: adminUser.id,
      startedAt: new Date(Date.now() - 3600000 * 5),
      resolvedAt: now,
    });
  }

  // 8. Intelligence Anomalies
  const anomSamples = [
    {
      dedupeKey: "anom_sec_001",
      category: "security",
      rule: "sec_rapid_failed_otp",
      severity: "high" as const,
      what: "Échecs répétés de vérification OTP pour le numéro +212669990011",
      why: "5 tentatives erronées consécutives détectées en moins de 3 minutes.",
      evidence: { phone: "+212669990011", attempts: 5, ip: "196.200.142.12" },
      nextStep: "Vérifier si le numéro appartient à un compte légitime ou bloquer temporairement les requêtes.",
    },
    {
      dedupeKey: "anom_fin_001",
      category: "transaction",
      rule: "fin_rapid_credit_spike",
      severity: "medium" as const,
      what: "Augmentation inhabituelle du solde de crédit pour Karim El Amrani",
      why: "Solde de crédit passé de 400 MAD à 1 850 MAD en 24h, dépassant le seuil d'alerte.",
      evidence: { customer: "Karim El Amrani", previousBalance: 4000, currentBalance: 34000 },
      nextStep: "Confirmer avec l'épicier la validation de l'achat en gros.",
    },
    {
      dedupeKey: "anom_ops_001",
      category: "operations",
      rule: "op_sync_lag",
      severity: "low" as const,
      what: "Terminal déconnecté depuis plus de 4 heures avec opérations en attente",
      why: "Appareil Samsung Galaxy A14 n'a pas synchronisé ses 2 opérations hors-ligne.",
      evidence: { device: "Samsung Galaxy A14", queueSize: 2, lastSeenMinutesAgo: 245 },
      nextStep: "Vérifier la connectivité Internet du commerçant.",
    },
  ];

  for (const a of anomSamples) {
    const ex = await db.select().from(intelligenceAnomalies).where(eq(intelligenceAnomalies.dedupeKey, a.dedupeKey)).limit(1);
    if (!ex.length) {
      await db.insert(intelligenceAnomalies).values({
        category: a.category,
        rule: a.rule,
        severity: a.severity,
        status: "open",
        shopId: primaryShop.id,
        dedupeKey: a.dedupeKey,
        what: a.what,
        why: a.why,
        evidence: a.evidence,
        nextStep: a.nextStep,
        detectorVersion: "anomaly-rules/1",
        createdAt: now,
      });
    }
  }

  // 9. Support Cases
  const existingCase = await db.select().from(supportCases).where(eq(supportCases.reference, "CS-10024")).limit(1);
  if (!existingCase.length) {
    await db.insert(supportCases).values({
      reference: "CS-10024",
      subject: "Demande de réimpression du reçu d'encaissement",
      category: "transaction_issue",
      priority: "normal",
      status: "open",
      merchantId: primaryShop.merchantId,
      shopId: primaryShop.id,
      createdBy: adminUser.id,
      createdAt: now,
    });

    await db.insert(supportCases).values({
      reference: "CS-10025",
      subject: "Changement de numéro de téléphone du gérant de boutique",
      category: "merchant_account",
      priority: "high",
      status: "in_progress",
      merchantId: primaryShop.merchantId,
      shopId: primaryShop.id,
      assignedTo: adminUser.id,
      createdBy: adminUser.id,
      createdAt: now,
    });
  }

  // 10. Audit Logs
  const auditSamples = [
    { action: "auth.login_failed", entityType: "session", metadata: { reason: "invalid_code", phone: "+212669990011" } },
    { action: "authz.denied", entityType: "admin_endpoint", metadata: { path: "/admin/settings", reason: "missing_permission" } },
    { action: "admin.denied", entityType: "platform", metadata: { permission: "billing.manage", code: "FORBIDDEN" } },
    { action: "payment.webhook_rejected", entityType: "webhook", metadata: { provider: "cmi", error: "invalid_signature" } },
  ];

  for (const as of auditSamples) {
    await db.insert(auditLogs).values({
      shopId: primaryShop.id,
      actorUserId: adminUser.id,
      action: as.action,
      entityType: as.entityType,
      requestId: randomUUID(),
      metadata: as.metadata,
      createdAt: now,
    });
  }

  // 11. Create or refresh admin session
  const token = randomToken(32);
  await db.insert(sessions).values({
    userId: adminUser.id,
    tokenHash: sha256(token),
    reauthenticatedAt: now,
    expiresAt: new Date(now.getTime() + 30 * 86400000),
  });

  const response = NextResponse.json({
    success: true,
    message: "Demo data successfully seeded!",
    sessionToken: token,
    adminPhone: adminUser.phone,
    summary: {
      merchants: merchantsData.length + 1,
      shops: createdShops.length,
      customers: customerList.length,
      payments: paymentSamples.length,
      notifications: notifSamples.length,
      anomalies: anomSamples.length,
    },
  });

  response.cookies.set("kredi_session", token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    maxAge: 30 * 86400,
  });

  return response;
}

export async function GET(req: Request) {
  const host = req.headers.get("host") || "192.168.0.102:3000";
  const proto = req.headers.get("x-forwarded-proto") || "http";
  const url = new URL(req.url, `${proto}://${host}`);
  const redirectTo = url.searchParams.get("redirect");
  const res = await POST();
  if (redirectTo && res instanceof NextResponse) {
    const targetUrl = new URL(redirectTo, `${proto}://${host}`);
    const redirectRes = NextResponse.redirect(targetUrl);
    const cookiesHeader = res.headers.get("set-cookie");
    if (cookiesHeader) {
      redirectRes.headers.set("set-cookie", cookiesHeader);
    }
    return redirectRes;
  }
  return res;
}
