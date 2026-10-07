/**
 * Request schemas shared by API routes and client forms. Amounts travel as
 * integer minor units; the client never sends balances.
 */
import { z } from "zod";
import { normalizeMoroccanMobile } from "./phone";
import { LOCALES } from "@/i18n/config";
import { SYNC_BATCH_MAX } from "./sync-protocol";

/** 1 centime .. 100 000 000,00 MAD; shop-level caps are enforced server-side. */
export const amountMinor = z.number().int().positive().max(10_000_000_000);
export const limitMinor = z.number().int().nonnegative().max(10_000_000_000).nullable();
export const uuid = z.string().uuid();
/** Client-generated operation id (UUID) used for idempotency and offline sync. */
export const operationId = z.string().uuid();

export const phone = z
  .string()
  .max(30)
  .transform((v, ctx) => {
    const n = normalizeMoroccanMobile(v);
    if (!n) {
      ctx.addIssue({ code: "custom", message: "phone" });
      return z.NEVER;
    }
    return n;
  });

export const personName = z
  .string()
  .trim()
  .min(2, "name")
  .max(60, "name")
  .refine((v) => !/[<>{}\u0000-\u001f]/.test(v), "name");

export const note = z.string().trim().max(140).optional();

/** Practical note on a customer. Short on purpose: not a file on the person. */
export const customerNotes = z
  .string()
  .trim()
  .max(200, "notes")
  .refine((v) => !/[<>{}\u0000-\u001f]/.test(v), "notes")
  .optional();

/** Offline/device context sent with money operations (all optional). */
const clientContext = {
  clientRecordedAt: z.string().datetime({ offset: true }).optional(),
  deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
  /** Only MAD is accepted; anything else is refused, never converted. */
  currency: z.literal("MAD").optional(),
};

// Money schemas are strict: an unexpected field (balance, effect, shopId…) is
// a manipulation attempt and is refused with VALIDATION.
const credit = z
  .object({
    amountMinor,
    note,
    operationId,
    overrideLimit: z.boolean().default(false),
    overrideReason: z.string().trim().min(3).max(200).optional(),
    notify: z.boolean().default(true),
    ...clientContext,
  })
  .strict();
const payment = z
  .object({
    amountMinor,
    method: z.literal("cash"),
    operationId,
    notify: z.boolean().default(true),
    ...clientContext,
  })
  .strict();
const cashSale = z.object({ amountMinor, note, operationId, ...clientContext }).strict();

/**
 * Phase 20 POS sale (online checkout and offline sync). Products and
 * quantities; prices are resolved on the server (an offline device may send
 * the price it showed, which is accepted and flagged when it differs).
 */
const qtyMilli = z.number().int().positive().max(1_000_000_000);
const saleLine = z
  .object({
    productId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(80).optional(),
    qtyMilli,
    unitPriceMinor: z.number().int().nonnegative().max(100_000_000).optional(),
    discountMinor: z.number().int().nonnegative().max(100_000_000).optional(),
  })
  .strict()
  .refine((l) => Boolean(l.productId) !== Boolean(l.name), "product_or_name");
const saleTender = z
  .object({
    cashMinor: z.number().int().nonnegative().max(1_000_000_000),
    creditMinor: z.number().int().nonnegative().max(1_000_000_000),
    cashSessionId: z.string().uuid().optional(),
    notify: z.boolean().optional(),
    overrideLimit: z.boolean().optional(),
    overrideReason: z.string().trim().min(3).max(200).optional(),
  })
  .strict();
const saleBody = z
  .object({
    operationId,
    lines: z.array(saleLine).min(1).max(100),
    promotionId: z.string().uuid().optional(),
    cartDiscountMinor: z.number().int().nonnegative().max(1_000_000_000).optional(),
    tender: saleTender,
    ...clientContext,
  })
  .strict();

const reversalBody = z
  .object({
    reason: z.enum(["wrong_amount", "wrong_customer", "duplicate", "other"]),
    comment: z.string().trim().max(200).optional(),
    replacementAmountMinor: amountMinor.optional(),
    operationId,
  })
  .strict();

/** A customer created offline (Phase 6 §12): the creation's operation id is its idempotency key. */
const syncCustomer = z
  .object({
    name: personName,
    phone,
    creditLimitMinor: limitMinor.optional(),
    notify: z.boolean().default(true),
    notes: customerNotes,
    language: z.enum(LOCALES).optional(),
    allowSimilar: z.boolean().default(false),
    operationId,
    clientRecordedAt: clientContext.clientRecordedAt,
    deviceId: clientContext.deviceId,
  })
  .strict();

export const schemas = {
  credit,
  sale: saleBody,
  payment,
  cashSale,
  requestOtp: z.object({ phone }),
  verifyOtp: z.object({ phone, code: z.string().regex(/^\d{6}$/, "code") }),
  locale: z.object({ locale: z.enum(LOCALES) }),
  createShop: z.object({
    shopName: personName,
    ownerName: personName,
    area: z.string().trim().max(80).optional(),
    defaultCreditLimitMinor: limitMinor,
    notifyCustomers: z.boolean(),
  }),
  createCustomer: z.object({
    name: personName,
    phone,
    creditLimitMinor: limitMinor.optional(),
    notify: z.boolean().default(true),
    notes: customerNotes,
    /** Language of this customer's messages (Phase 5 §54); the customer's own later choice wins. */
    language: z.enum(LOCALES).optional(),
    /** Set after the merchant answered "C'est quelqu'un d'autre" to a similar-name warning. */
    allowSimilar: z.boolean().default(false),
  }),
  updateCustomer: z
    .object({
      name: personName.optional(),
      notes: customerNotes.nullable(),
      status: z.enum(["active", "suspended"]).optional(),
    })
    .strict()
    .refine((v) => v.name !== undefined || v.notes !== undefined || v.status !== undefined, "empty"),
  preferences: z
    .object({
      smsOptOut: z.boolean().optional(),
      locale: z.enum(LOCALES).optional(),
      channel: z.enum(["sms", "whatsapp", "email", "push"]).optional(),
    })
    .strict(),
  reversal: reversalBody,
  limit: z.object({ creditLimitMinor: limitMinor }).strict(),
  /** Customer online payment. Strict: a status, balance or other currency in the body is refused. */
  initiatePayment: z
    .object({ accountId: uuid, amountMinor, idempotencyKey: uuid, currency: z.literal("MAD").optional() })
    .strict(),
  receiptLink: z.object({}).strict(),
  pushDevice: z
    .object({ platform: z.enum(["web", "android", "ios"]), token: z.string().min(16).max(4096) })
    .strict(),
  disputeStatus: z
    .object({ status: z.enum(["under_review", "resolved", "rejected"]), resolution: z.string().trim().max(300).optional() })
    .strict(),
  shopSettings: z.object({
    defaultCreditLimitMinor: limitMinor.optional(),
    overdueAfterDays: z.union([z.literal(15), z.literal(30), z.literal(60)]).optional(),
    allowOwnerOverLimit: z.boolean().optional(),
    notifyCustomers: z.boolean().optional(),
  }),
  addStaff: z.object({ name: personName, phone, role: z.enum(["staff", "manager"]) }),
  qrResolve: z.object({ token: z.string().min(20).max(200) }),
  dispute: z.object({
    reason: z.enum(["not_mine", "wrong_amount", "payment_missing"]),
    comment: z.string().trim().max(300).optional(),
  }),
  /**
   * POST /api/sync (Phase 6). Protocol 1 (no `protocol` field) carried only
   * credit, payment and cash sale with a server account id. Protocol 2 adds
   * customer creation and reversal, and lets an operation target a customer
   * created offline by that creation's operation id (`accountRef`).
   */
  sync: z
    .object({
      protocol: z.number().int().positive().max(1000).optional(),
      /** Phase 13: the shop the queued operations were recorded in (checked against the session's shop). */
      shopId: uuid.optional(),
      deviceId: clientContext.deviceId,
      appVersion: z.string().regex(/^[0-9A-Za-z.+-]{1,32}$/).optional(),
      localSchemaVersion: z.number().int().positive().max(1000).optional(),
      queue: z.object({ size: z.number().int().nonnegative().max(1_000_000), oldestCreatedAt: z.string().datetime({ offset: true }).optional() }).strict().optional(),
      operations: z
        .array(
          z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("createCustomer"), body: syncCustomer }).strict(),
            z.object({ kind: z.literal("credit"), accountId: uuid.optional(), accountRef: operationId.optional(), body: credit }).strict(),
            z.object({ kind: z.literal("payment"), accountId: uuid.optional(), accountRef: operationId.optional(), body: payment }).strict(),
            z.object({ kind: z.literal("cashSale"), body: cashSale }).strict(),
            z.object({ kind: z.literal("reversal"), transactionId: uuid, body: reversalBody }).strict(),
            z.object({ kind: z.literal("sale"), accountId: uuid.optional(), accountRef: operationId.optional(), body: saleBody.extend({ tender: saleTender.omit({ cashSessionId: true, overrideLimit: true, overrideReason: true }) }) }).strict(),
          ]),
        )
        .min(1)
        .max(SYNC_BATCH_MAX),
    })
    .strict()
    .superRefine((v, ctx) => {
      v.operations.forEach((o, i) => {
        if ((o.kind === "credit" || o.kind === "payment") && Boolean(o.accountId) === Boolean(o.accountRef)) {
          ctx.addIssue({ code: "custom", path: ["operations", i, "accountId"], message: "target" });
        }
        if ((o.kind === "createCustomer" || o.kind === "reversal" || ("accountRef" in o && o.accountRef)) && (v.protocol ?? 1) < 2) {
          ctx.addIssue({ code: "custom", path: ["operations", i, "kind"], message: "protocol" });
        }
        if (o.kind === "sale" && (v.protocol ?? 1) < 3) ctx.addIssue({ code: "custom", path: ["operations", i, "kind"], message: "protocol" });
        if (o.kind === "sale" && o.accountId && o.accountRef) ctx.addIssue({ code: "custom", path: ["operations", i, "accountId"], message: "target" });
      });
    }),
} as const;

export type CreditInput = z.infer<typeof schemas.credit>;
export type PaymentInput = z.infer<typeof schemas.payment>;
export type CashSaleInput = z.infer<typeof schemas.cashSale>;
export type ReversalInput = z.infer<typeof schemas.reversal>;
export type CreateCustomerInput = z.infer<typeof schemas.createCustomer>;
export type UpdateCustomerInput = z.infer<typeof schemas.updateCustomer>;
export type CreateShopInput = z.infer<typeof schemas.createShop>;
export type ShopSettingsInput = z.infer<typeof schemas.shopSettings>;
