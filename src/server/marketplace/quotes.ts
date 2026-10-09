import "server-only";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  marketplaceProviders,
  marketplaceQuotes,
  marketplaceQuoteLines,
  type QuoteStatus,
} from "../db/schema";
import { AppError } from "../errors";
import { newReference } from "../secret";
import type { MerchantContext } from "../auth/context";

export interface RequestQuoteInput {
  providerId: string;
  listingId?: string | null;
  shopId: string;
  requestNotes?: string | null;
  lines: {
    listingId?: string | null;
    description: string;
    qtyMilli: number;
    unit: string;
  }[];
}

export async function requestQuote(
  db: Db,
  ctx: MerchantContext,
  input: RequestQuoteInput
) {
  if (!input.lines || input.lines.length === 0) {
    throw new AppError("VALIDATION", { reason: "Quote request must contain at least one line item" });
  }

  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, input.providerId))
    .limit(1);

  if (!provider || (provider.status !== "verified" && provider.status !== "active")) {
    throw new AppError("INVALID_STATE", { reason: "Provider is not currently active on the marketplace" });
  }

  const reference = newReference("MP-RFQ");

  return await db.transaction(async (tx) => {
    const [quote] = await tx
      .insert(marketplaceQuotes)
      .values({
        merchantId: ctx.shop.merchantId,
        shopId: input.shopId,
        providerId: provider.id,
        listingId: input.listingId ?? null,
        reference,
        version: 1,
        status: "requested",
        subtotalMinor: 0,
        taxMinor: 0,
        shippingMinor: 0,
        totalMinor: 0,
        currency: "MAD",
        requestNotes: input.requestNotes ?? null,
        createdBy: ctx.userId,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    if (!quote) {
      throw new AppError("INTERNAL", { reason: "Failed to create quote" });
    }

    const createdLines = [];
    for (const line of input.lines) {
      const [quoteLine] = await tx
        .insert(marketplaceQuoteLines)
        .values({
          quoteId: quote.id,
          listingId: line.listingId ?? null,
          description: line.description,
          qtyMilli: line.qtyMilli,
          unit: line.unit,
          unitPriceMinor: 0,
          lineTotalMinor: 0,
        })
        .returning();
      createdLines.push(quoteLine);
    }

    return { ...quote, lines: createdLines };
  });
}

export interface ProvideQuoteInput {
  quoteId: string;
  providerMerchantId: string;
  validUntil: Date;
  shippingMinor?: number;
  taxMinor?: number;
  providerNotes?: string | null;
  lines: {
    id: string;
    unitPriceMinor: number;
  }[];
}

export async function provideQuote(
  db: Db,
  input: ProvideQuoteInput
) {
  const [quote] = await db
    .select()
    .from(marketplaceQuotes)
    .where(eq(marketplaceQuotes.id, input.quoteId))
    .limit(1);

  if (!quote) {
    throw new AppError("NOT_FOUND", { reason: "Quote request not found" });
  }

  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, quote.providerId))
    .limit(1);

  if (!provider || provider.merchantId !== input.providerMerchantId) {
    throw new AppError("FORBIDDEN", { reason: "Only the assigned provider can submit a quote" });
  }

  if (quote.status !== "requested" && quote.status !== "quoted") {
    throw new AppError("INVALID_STATE", { reason: `Cannot update quote in status ${quote.status}` });
  }

  return await db.transaction(async (tx) => {
    let subtotal = 0;

    for (const updateLine of input.lines) {
      const [existingLine] = await tx
        .select()
        .from(marketplaceQuoteLines)
        .where(
          and(
            eq(marketplaceQuoteLines.id, updateLine.id),
            eq(marketplaceQuoteLines.quoteId, quote.id)
          )
        )
        .limit(1);

      if (!existingLine) continue;

      // qty is in milli (1000 = 1 unit)
      const lineTotal = Math.round((updateLine.unitPriceMinor * existingLine.qtyMilli) / 1000);
      subtotal += lineTotal;

      await tx
        .update(marketplaceQuoteLines)
        .set({
          unitPriceMinor: updateLine.unitPriceMinor,
          lineTotalMinor: lineTotal,
        })
        .where(eq(marketplaceQuoteLines.id, existingLine.id));
    }

    const shipping = input.shippingMinor ?? 0;
    const tax = input.taxMinor ?? 0;
    const total = subtotal + shipping + tax;
    const newVersion = quote.status === "quoted" ? quote.version + 1 : quote.version;

    const [updatedQuote] = await tx
      .update(marketplaceQuotes)
      .set({
        version: newVersion,
        status: "quoted",
        subtotalMinor: subtotal,
        taxMinor: tax,
        shippingMinor: shipping,
        totalMinor: total,
        validUntil: input.validUntil,
        providerNotes: input.providerNotes ?? quote.providerNotes,
        updatedAt: new Date(),
      })
      .where(eq(marketplaceQuotes.id, quote.id))
      .returning();

    const lines = await tx
      .select()
      .from(marketplaceQuoteLines)
      .where(eq(marketplaceQuoteLines.quoteId, quote.id));

    if (!updatedQuote) {
      throw new AppError("INTERNAL", { reason: "Failed to update quote" });
    }

    return { ...updatedQuote, lines };
  });
}

export async function acceptQuote(
  db: Db,
  ctx: MerchantContext,
  quoteId: string
) {
  const [quote] = await db
    .select()
    .from(marketplaceQuotes)
    .where(
      and(
        eq(marketplaceQuotes.id, quoteId),
        eq(marketplaceQuotes.merchantId, ctx.shop.merchantId)
      )
    )
    .limit(1);

  if (!quote) {
    throw new AppError("NOT_FOUND", { reason: "Quote not found for current merchant" });
  }

  if (quote.status !== "quoted") {
    throw new AppError("INVALID_STATE", { reason: `Cannot accept quote in status: ${quote.status}` });
  }

  if (quote.validUntil && new Date() > quote.validUntil) {
    await db
      .update(marketplaceQuotes)
      .set({ status: "expired", updatedAt: new Date() })
      .where(eq(marketplaceQuotes.id, quote.id));
    throw new AppError("INVALID_STATE", { reason: "This quote has expired. Please request a new quote." });
  }

  const [accepted] = await db
    .update(marketplaceQuotes)
    .set({
      status: "accepted",
      acceptedAt: new Date(),
      acceptedBy: ctx.userId,
      updatedAt: new Date(),
    })
    .where(eq(marketplaceQuotes.id, quote.id))
    .returning();

  return accepted;
}

export async function getQuoteDetail(
  db: Db,
  quoteId: string,
  userMerchantId: string
) {
  const [quote] = await db
    .select()
    .from(marketplaceQuotes)
    .where(eq(marketplaceQuotes.id, quoteId))
    .limit(1);

  if (!quote) {
    throw new AppError("NOT_FOUND", { reason: "Quote not found" });
  }

  const [provider] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, quote.providerId))
    .limit(1);

  if (quote.merchantId !== userMerchantId && (!provider || provider.merchantId !== userMerchantId)) {
    throw new AppError("FORBIDDEN", { reason: "You do not have access to this quote" });
  }

  const lines = await db
    .select()
    .from(marketplaceQuoteLines)
    .where(eq(marketplaceQuoteLines.quoteId, quote.id));

  return { ...quote, lines, provider };
}
