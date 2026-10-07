import "server-only";
import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { foldName } from "@/lib/search";
import type { Db } from "../db/client";
import {
  marketplaceCategories,
  marketplaceListings,
  marketplaceOffers,
  marketplaceProviders,
  type ListingStatus,
  type MarketplaceCategoryKind,
} from "../db/schema";
import { AppError } from "../errors";
import type { MerchantContext } from "../auth/context";

export interface CreateListingInput {
  providerId: string;
  categoryCode: string;
  title: string;
  description?: string | null;
  pricingModel?: "fixed" | "quote_required" | "tiered";
  priceMinor?: number | null;
  unit?: string;
  minOrderQtyMilli?: number;
  leadTimeDays?: number;
  offers?: {
    title: string;
    description?: string | null;
    fixedPriceMinor?: number;
    discountBp?: number;
    minQuantityMilli?: number;
  }[];
}

export async function createListing(
  db: Db,
  ctx: MerchantContext,
  input: CreateListingInput
) {
  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(
      and(
        eq(marketplaceProviders.id, input.providerId),
        eq(marketplaceProviders.merchantId, ctx.shop.merchantId)
      )
    )
    .limit(1);

  if (!provider) {
    throw new AppError("NOT_FOUND", { reason: "Provider not found for current merchant" });
  }

  if (provider.status === "suspended" || provider.status === "revoked") {
    throw new AppError("FORBIDDEN", { reason: "Provider is suspended or revoked" });
  }

  return await db.transaction(async (tx) => {
    const [listing] = await tx
      .insert(marketplaceListings)
      .values({
        providerId: provider.id,
        categoryCode: input.categoryCode,
        title: input.title,
        titleSearch: foldName(input.title),
        description: input.description ?? null,
        pricingModel: input.pricingModel ?? "fixed",
        priceMinor: input.priceMinor ?? null,
        unit: input.unit ?? "unit",
        minOrderQtyMilli: input.minOrderQtyMilli ?? 1000,
        currency: "MAD",
        leadTimeDays: input.leadTimeDays ?? 1,
        status: provider.status === "active" || provider.status === "verified" ? "published" : "draft",
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    if (!listing) {
      throw new AppError("INTERNAL", { reason: "Failed to create listing" });
    }

    const createdOffers = [];
    if (input.offers && input.offers.length > 0) {
      for (const o of input.offers) {
        const [offer] = await tx
          .insert(marketplaceOffers)
          .values({
            listingId: listing.id,
            title: o.title,
            description: o.description ?? null,
            fixedPriceMinor: o.fixedPriceMinor ?? null,
            discountBp: o.discountBp ?? null,
            minQuantityMilli: o.minQuantityMilli ?? 1000,
            active: true,
            createdAt: new Date(),
          })
          .returning();
        createdOffers.push(offer);
      }
    }

    return { ...listing, offers: createdOffers };
  });
}

export async function listCategories(db: Db, kind?: MarketplaceCategoryKind) {
  const conditions = [eq(marketplaceCategories.active, true)];
  if (kind) {
    conditions.push(eq(marketplaceCategories.kind, kind));
  }
  return await db
    .select()
    .from(marketplaceCategories)
    .where(and(...conditions))
    .orderBy(marketplaceCategories.sortOrder);
}

export interface SearchMarketplaceInput {
  query?: string;
  categoryCode?: string;
  categoryKind?: MarketplaceCategoryKind;
  region?: string;
  pricingModel?: "fixed" | "quote_required" | "tiered";
  limit?: number;
  offset?: number;
}

export async function searchListings(db: Db, filter: SearchMarketplaceInput) {
  const conditions = [
    eq(marketplaceListings.status, "published"),
    inArray(marketplaceProviders.status, ["verified", "active"]),
  ];

  if (filter.query && filter.query.trim().length > 0) {
    const q = `%${filter.query.trim().toLowerCase()}%`;
    conditions.push(
      or(
        ilike(marketplaceListings.titleSearch, q),
        ilike(marketplaceProviders.nameSearch, q)
      )!
    );
  }

  if (filter.categoryCode) {
    conditions.push(eq(marketplaceListings.categoryCode, filter.categoryCode));
  }

  if (filter.categoryKind) {
    conditions.push(eq(marketplaceCategories.kind, filter.categoryKind));
  }

  if (filter.pricingModel) {
    conditions.push(eq(marketplaceListings.pricingModel, filter.pricingModel));
  }

  const results = await db
    .select({
      id: marketplaceListings.id,
      title: marketplaceListings.title,
      description: marketplaceListings.description,
      pricingModel: marketplaceListings.pricingModel,
      priceMinor: marketplaceListings.priceMinor,
      unit: marketplaceListings.unit,
      minOrderQtyMilli: marketplaceListings.minOrderQtyMilli,
      currency: marketplaceListings.currency,
      leadTimeDays: marketplaceListings.leadTimeDays,
      createdAt: marketplaceListings.createdAt,
      category: {
        code: marketplaceCategories.code,
        name: marketplaceCategories.name,
        nameAr: marketplaceCategories.nameAr,
        kind: marketplaceCategories.kind,
      },
      provider: {
        id: marketplaceProviders.id,
        slug: marketplaceProviders.slug,
        name: marketplaceProviders.name,
        operatingRegions: marketplaceProviders.operatingRegions,
        verificationTier: marketplaceProviders.verificationTier,
        isVerified: sql<boolean>`${marketplaceProviders.verificationTier} in ('standard', 'certified')`,
        ratingAvg: marketplaceProviders.ratingAvg,
        ratingCount: marketplaceProviders.ratingCount,
      },
    })
    .from(marketplaceListings)
    .innerJoin(marketplaceProviders, eq(marketplaceListings.providerId, marketplaceProviders.id))
    .innerJoin(marketplaceCategories, eq(marketplaceListings.categoryCode, marketplaceCategories.code))
    .where(and(...conditions))
    .orderBy(desc(marketplaceListings.createdAt))
    .limit(filter.limit ?? 30)
    .offset(filter.offset ?? 0);

  if (filter.region && filter.region !== "all_morocco") {
    return results.filter(
      (r) =>
        r.provider.operatingRegions.includes("all_morocco") ||
        r.provider.operatingRegions.includes(filter.region!)
    );
  }

  return results;
}

export async function getListingDetail(db: Db, id: string) {
  const [listing] = await db
    .select({
      id: marketplaceListings.id,
      title: marketplaceListings.title,
      description: marketplaceListings.description,
      pricingModel: marketplaceListings.pricingModel,
      priceMinor: marketplaceListings.priceMinor,
      unit: marketplaceListings.unit,
      minOrderQtyMilli: marketplaceListings.minOrderQtyMilli,
      currency: marketplaceListings.currency,
      leadTimeDays: marketplaceListings.leadTimeDays,
      status: marketplaceListings.status,
      createdAt: marketplaceListings.createdAt,
      category: {
        code: marketplaceCategories.code,
        name: marketplaceCategories.name,
        nameAr: marketplaceCategories.nameAr,
        kind: marketplaceCategories.kind,
      },
      provider: {
        id: marketplaceProviders.id,
        slug: marketplaceProviders.slug,
        name: marketplaceProviders.name,
        phone: marketplaceProviders.phone,
        email: marketplaceProviders.email,
        operatingRegions: marketplaceProviders.operatingRegions,
        verificationTier: marketplaceProviders.verificationTier,
        isVerified: sql<boolean>`${marketplaceProviders.verificationTier} in ('standard', 'certified')`,
        ratingAvg: marketplaceProviders.ratingAvg,
        ratingCount: marketplaceProviders.ratingCount,
        orderCount: marketplaceProviders.orderCount,
      },
    })
    .from(marketplaceListings)
    .innerJoin(marketplaceProviders, eq(marketplaceListings.providerId, marketplaceProviders.id))
    .innerJoin(marketplaceCategories, eq(marketplaceListings.categoryCode, marketplaceCategories.code))
    .where(
      and(
        eq(marketplaceListings.id, id),
        eq(marketplaceListings.status, "published"),
        inArray(marketplaceProviders.status, ["verified", "active"])
      )
    )
    .limit(1);

  if (!listing) {
    throw new AppError("NOT_FOUND", { reason: "Marketplace listing not found or inactive" });
  }

  const offers = await db
    .select()
    .from(marketplaceOffers)
    .where(and(eq(marketplaceOffers.listingId, listing.id), eq(marketplaceOffers.active, true)))
    .orderBy(marketplaceOffers.minQuantityMilli);

  return { ...listing, offers };
}
