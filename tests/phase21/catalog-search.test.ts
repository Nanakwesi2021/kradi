import { describe, it, expect, beforeEach } from "vitest";
import { freshDb, merchantWithShop } from "../helpers";
import { testAdminActor, createVerifiedProvider, createSampleListing } from "./world";
import { searchListings, getListingDetail, listCategories } from "@/server/marketplace/catalog";
import type { Db } from "@/server/db/client";

describe("Phase 21: Marketplace Catalog & Search Discovery", () => {
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
  });

  it("lists marketplace categories properly", async () => {
    const admin = await testAdminActor(db);
    const { ctx } = await merchantWithShop(db, "Provider Shop");
    await createVerifiedProvider(db, ctx, admin);

    const categories = await listCategories(db);
    expect(categories.length).toBeGreaterThanOrEqual(4);
    expect(categories.some((c) => c.code === "suppliers_food")).toBe(true);
    expect(categories.some((c) => c.code === "logistics_delivery")).toBe(true);
  });

  it("publishes listings and allows discovery via search filter", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Grossiste Casablanca");
    const provider = await createVerifiedProvider(db, providerCtx, admin, {
      operatingRegions: ["Casablanca-Settat"],
    });

    await createSampleListing(db, providerCtx, provider.id, {
      title: "Carton Couscous Dari 1kg x 10",
      priceMinor: 14500, // 145.00 MAD
    });

    await createSampleListing(db, providerCtx, provider.id, {
      title: "Farine Fleur Fandy 5kg x 4",
      priceMinor: 11000, // 110.00 MAD
    });

    // 1. Search all
    const all = await searchListings(db, {});
    expect(all.length).toBe(2);

    // 2. Query filter
    const couscousResults = await searchListings(db, { query: "couscous" });
    expect(couscousResults.length).toBe(1);
    expect(couscousResults[0]!.title).toContain("Couscous Dari");

    // 3. Category filter
    const foodResults = await searchListings(db, { categoryCode: "suppliers_food" });
    expect(foodResults.length).toBe(2);

    const logisticsResults = await searchListings(db, { categoryCode: "logistics_delivery" });
    expect(logisticsResults.length).toBe(0);

    // 4. Region filter
    const casaResults = await searchListings(db, { region: "Casablanca-Settat" });
    expect(casaResults.length).toBe(2);

    const agadirResults = await searchListings(db, { region: "Souss-Massa" });
    expect(agadirResults.length).toBe(0);
  });

  it("fetches listing details with attached promotional offers", async () => {
    const admin = await testAdminActor(db);
    const { ctx: providerCtx } = await merchantWithShop(db, "Grossiste Casablanca");
    const provider = await createVerifiedProvider(db, providerCtx, admin);

    const created = await createSampleListing(db, providerCtx, provider.id);
    const detail = await getListingDetail(db, created.id);

    expect(detail.id).toBe(created.id);
    expect(detail.offers.length).toBe(1);
    expect(detail.offers[0]!.title).toContain("Palette 24 Cartons");
    expect(detail.provider.name).toBe(provider.name);
    expect(detail.provider.isVerified).toBe(true);
  });
});
