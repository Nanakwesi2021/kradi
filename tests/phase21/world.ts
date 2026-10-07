import { sql } from "drizzle-orm";
import type { Db } from "@/server/db/client";
import type { MerchantContext } from "@/server/auth/context";
import { applyAsProvider, transitionProviderStatus } from "@/server/marketplace/provider";
import { createListing } from "@/server/marketplace/catalog";
import { merchantWithShop, actorFor } from "../helpers";
import { marketplaceCategories } from "@/server/db/schema";
import type { AdminActor } from "@/server/admin/core";

export async function ensureDefaultCategories(db: Db) {
  const existing = await db.select().from(marketplaceCategories).limit(1);
  if (existing.length > 0) return;

  await db.insert(marketplaceCategories).values([
    {
      code: "suppliers_food",
      name: "Alimentation Générale & Boissons",
      nameAr: "المواد الغذائية والمشروبات",
      kind: "supplier",
      active: true,
      sortOrder: 1,
    },
    {
      code: "logistics_delivery",
      name: "Livraison & Messagerie",
      nameAr: "التوصيل والشحن",
      kind: "logistics",
      active: true,
      sortOrder: 2,
    },
    {
      code: "services_pos",
      name: "Installation & Maintenance TPE",
      nameAr: "تركيب وصيانة أجهزة الدفع",
      kind: "technology",
      active: true,
      sortOrder: 3,
    },
    {
      code: "telecom_internet",
      name: "Télécoms & Connectivité",
      nameAr: "الاتصالات والإنترنت",
      kind: "business_service",
      active: true,
      sortOrder: 4,
    },
  ]);
}

export async function testAdminActor(db: Db): Promise<AdminActor> {
  const base = await actorFor(db, "+212660000001", "Platform Admin");
  return {
    ...base,
    adminRole: "platform_admin",
  };
}

export async function createVerifiedProvider(
  db: Db,
  merchantCtx: MerchantContext,
  adminActor: AdminActor,
  opts?: {
    name?: string;
    categoryCodes?: string[];
    operatingRegions?: string[];
    commissionRateBp?: number;
  }
) {
  await ensureDefaultCategories(db);

  const provider = await applyAsProvider(db, merchantCtx, {
    name: opts?.name ?? "Distributeur Atlas SARL",
    categoryCodes: opts?.categoryCodes ?? ["suppliers_food"],
    businessRegistration: "RC-CASABLANCA-123456",
    ice: "001234567890123",
    phone: "+212522112233",
    email: "contact@atlas-distrib.ma",
    operatingRegions: opts?.operatingRegions ?? ["Casablanca-Settat", "Rabat-Salé-Kénitra"],
    description: "Fournisseur grossiste agréé en produits agroalimentaires et boissons.",
  });

  // Admin verifies and activates provider
  await transitionProviderStatus(db, adminActor, {
    providerId: provider.id,
    toStatus: "verified",
    tier: "standard",
    notes: "Documents RC et ICE vérifiés avec succès.",
    documentsVerified: ["RC", "ICE", "Attestation Fiscale"],
  });

  const activeProvider = await transitionProviderStatus(db, adminActor, {
    providerId: provider.id,
    toStatus: "active",
    tier: "standard",
    notes: "Fournisseur activé sur la marketplace.",
  });

  return activeProvider;
}

export async function createSampleListing(
  db: Db,
  providerMerchantCtx: MerchantContext,
  providerId: string,
  opts?: {
    title?: string;
    priceMinor?: number;
    categoryCode?: string;
  }
) {
  return await createListing(db, providerMerchantCtx, {
    providerId,
    categoryCode: opts?.categoryCode ?? "suppliers_food",
    title: opts?.title ?? "Huile d'olive Vierge Extra 5L (Carton de 4)",
    description: "Huile d'olive marocaine de qualité supérieure pressée à froid.",
    pricingModel: "fixed",
    priceMinor: opts?.priceMinor ?? 42000, // 420.00 MAD
    unit: "carton",
    minOrderQtyMilli: 1000,
    leadTimeDays: 2,
    offers: [
      {
        title: "Palette 24 Cartons (Prix dégressif)",
        description: "Remise pour achat à la palette",
        fixedPriceMinor: 38000, // 380.00 MAD
        minQuantityMilli: 24000,
        discountBp: 950,
      },
    ],
  });
}
