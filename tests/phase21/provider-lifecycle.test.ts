import { describe, it, expect, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb } from "../helpers";
import { merchantWithShop } from "../helpers";
import { testAdminActor, ensureDefaultCategories } from "./world";
import {
  applyAsProvider,
  getProviderById,
  getProviderPublic,
  transitionProviderStatus,
  listProvidersForAdmin,
} from "@/server/marketplace/provider";
import { marketplaceProviderVerifications } from "@/server/db/schema";
import type { Db } from "@/server/db/client";

describe("Phase 21: Marketplace Provider Lifecycle", () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
    await ensureDefaultCategories(db);
  });

  it("applies as provider in APPLIED state with initial audit verification event", async () => {
    const { ctx } = await merchantWithShop(db, "Fournisseur Test");
    const provider = await applyAsProvider(db, ctx, {
      name: "Atlas Logistique SARL",
      categoryCodes: ["logistics_delivery"],
      businessRegistration: "RC-RABAT-998877",
      ice: "009876543210001",
      phone: "+212537112233",
      email: "contact@atlas-log.ma",
      description: "Service de livraison express inter-villes.",
    });

    expect(provider).toBeDefined();
    expect(provider.status).toBe("applied");
    expect(provider.verificationTier).toBe("basic");
    expect(provider.verifiedAt).toBeNull();

    // Check verification audit trail
    const verifs = await db
      .select()
      .from(marketplaceProviderVerifications)
      .where(eq(marketplaceProviderVerifications.providerId, provider.id));

    expect(verifs.length).toBe(1);
    expect(verifs[0]!.toStatus).toBe("applied");
    expect(verifs[0]!.notes).toContain("Provider application submitted");
  });

  it("admin transitions provider lifecycle: APPLIED -> VERIFIED -> ACTIVE", async () => {
    const { ctx } = await merchantWithShop(db, "Fournisseur Test");
    const admin = await testAdminActor(db);

    const provider = await applyAsProvider(db, ctx, {
      name: "Tazi Équipements POS",
      categoryCodes: ["services_pos"],
      phone: "+212522998877",
      email: "tazi@pos-maroc.ma",
    });

    // 1. Transition to VERIFIED
    const verified = await transitionProviderStatus(db, admin, {
      providerId: provider.id,
      toStatus: "verified",
      tier: "standard",
      notes: "Contrôle de conformité et Kbis/RC validés.",
      documentsVerified: ["RC", "ICE"],
    });

    expect(verified).toBeDefined();
    expect(verified!.status).toBe("verified");
    expect(verified!.verificationTier).toBe("standard");
    expect(verified!.verifiedAt).not.toBeNull();
    expect(verified!.verifiedBy).toBe(admin.userId);

    // 2. Transition to ACTIVE
    const active = await transitionProviderStatus(db, admin, {
      providerId: provider.id,
      toStatus: "active",
      notes: "Activation complète sur le portail marketplace.",
    });

    expect(active).toBeDefined();
    expect(active!.status).toBe("active");

    // Public detail access verifies isVerified = true
    const publicProfile = await getProviderPublic(db, active!.id);
    expect(publicProfile.isVerified).toBe(true);
    expect(publicProfile.name).toBe("Tazi Équipements POS");
  });

  it("rejects invalid state transitions (e.g. APPLIED directly to ACTIVE)", async () => {
    const { ctx } = await merchantWithShop(db, "Fournisseur Test");
    const admin = await testAdminActor(db);

    const provider = await applyAsProvider(db, ctx, {
      name: "Service Direct SARL",
      categoryCodes: ["services_pos"],
      phone: "+212522001122",
      email: "direct@maroc.ma",
    });

    await expect(
      transitionProviderStatus(db, admin, {
        providerId: provider.id,
        toStatus: "active",
        notes: "Tentative d'activation directe illégale.",
      })
    ).rejects.toThrow();
  });

  it("suspends and revokes provider when requested by admin", async () => {
    const { ctx } = await merchantWithShop(db, "Fournisseur Test");
    const admin = await testAdminActor(db);

    const provider = await applyAsProvider(db, ctx, {
      name: "Fournisseur Risqué",
      categoryCodes: ["suppliers_food"],
      phone: "+212522778899",
      email: "risk@fournisseur.ma",
    });

    await transitionProviderStatus(db, admin, {
      providerId: provider.id,
      toStatus: "verified",
      notes: "Vérifié initialement",
    });

    const suspended = await transitionProviderStatus(db, admin, {
      providerId: provider.id,
      toStatus: "suspended",
      notes: "Signalement d'irrégularités de livraison.",
    });

    expect(suspended).toBeDefined();
    expect(suspended!.status).toBe("suspended");

    // Suspended providers cannot be fetched via getProviderPublic
    await expect(getProviderPublic(db, suspended!.id)).rejects.toThrow();
  });
});
