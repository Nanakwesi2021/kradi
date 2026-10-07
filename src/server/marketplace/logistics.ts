import "server-only";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  marketplaceOrders,
  marketplaceProviders,
  marketplaceShipments,
  marketplaceShipmentEvents,
  type ShipmentStatus,
} from "../db/schema";
import { AppError } from "../errors";
import { newReference } from "../secret";

export const SHIPMENT_TRANSITIONS: Record<
  ShipmentStatus,
  readonly ShipmentStatus[]
> = {
  requested: ["accepted", "cancelled"],
  accepted: ["pickup_scheduled", "cancelled"],
  pickup_scheduled: ["picked_up", "cancelled"],
  picked_up: ["in_transit", "failed", "cancelled"],
  in_transit: ["delivered", "failed", "cancelled"],
  delivered: [],
  failed: ["in_transit", "cancelled"],
  cancelled: [],
};

export interface CreateShipmentInput {
  orderId: string;
  carrierProviderId: string;
  trackingReference?: string | null;
  estimatedDeliveryAt?: Date | null;
  actorUserId?: string | null;
}

export async function createShipment(
  db: Db,
  input: CreateShipmentInput
) {
  const [order] = await db
    .select()
    .from(marketplaceOrders)
    .where(eq(marketplaceOrders.id, input.orderId))
    .limit(1);

  if (!order) {
    throw new AppError("NOT_FOUND", { reason: "Marketplace order not found" });
  }

  const [carrier] = await db
    .select()
    .from(marketplaceProviders)
    .where(eq(marketplaceProviders.id, input.carrierProviderId))
    .limit(1);

  if (!carrier || (carrier.status !== "verified" && carrier.status !== "active")) {
    throw new AppError("INVALID_STATE", { reason: "Carrier provider is not active" });
  }

  const trackingRef = input.trackingReference ?? newReference("TRK");

  return await db.transaction(async (tx) => {
    const [shipment] = await tx
      .insert(marketplaceShipments)
      .values({
        orderId: order.id,
        carrierProviderId: carrier.id,
        trackingReference: trackingRef,
        status: "requested",
        estimatedDeliveryAt: input.estimatedDeliveryAt ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    if (!shipment) {
      throw new AppError("INTERNAL", { reason: "Failed to create shipment" });
    }

    await tx.insert(marketplaceShipmentEvents).values({
      shipmentId: shipment.id,
      fromStatus: "requested",
      toStatus: "requested",
      location: null,
      description: "Shipment requested with logistics provider.",
      actorUserId: input.actorUserId ?? null,
      createdAt: new Date(),
    });

    return shipment;
  });
}

export async function updateShipmentStatus(
  db: Db,
  shipmentId: string,
  toStatus: ShipmentStatus,
  opts?: {
    actorUserId?: string | null;
    location?: string | null;
    description?: string;
    proofOfDeliveryUrl?: string | null;
    recipientSignatureName?: string | null;
  }
) {
  const [shipment] = await db
    .select()
    .from(marketplaceShipments)
    .where(eq(marketplaceShipments.id, shipmentId))
    .limit(1);

  if (!shipment) {
    throw new AppError("NOT_FOUND", { reason: "Shipment not found" });
  }

  const allowed = SHIPMENT_TRANSITIONS[shipment.status];
  if (!allowed.includes(toStatus)) {
    throw new AppError("INVALID_STATE", {
      reason: `Cannot transition shipment from ${shipment.status} to ${toStatus}. Allowed: ${allowed.join(", ")}`,
    });
  }

  const now = new Date();
  const updateData: Partial<typeof marketplaceShipments.$inferInsert> = {
    status: toStatus,
    updatedAt: now,
  };

  if (toStatus === "delivered") {
    updateData.deliveredAt = now;
    if (opts?.proofOfDeliveryUrl) {
      updateData.proofOfDeliveryUrl = opts.proofOfDeliveryUrl;
    }
    if (opts?.recipientSignatureName) {
      updateData.recipientSignatureName = opts.recipientSignatureName;
    }
  }

  return await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(marketplaceShipments)
      .set(updateData)
      .where(eq(marketplaceShipments.id, shipment.id))
      .returning();

    await tx.insert(marketplaceShipmentEvents).values({
      shipmentId: shipment.id,
      fromStatus: shipment.status,
      toStatus,
      location: opts?.location ?? null,
      description: opts?.description ?? `Shipment status updated to ${toStatus}.`,
      actorUserId: opts?.actorUserId ?? null,
      createdAt: now,
    });

    return updated;
  });
}
