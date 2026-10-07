/**
 * Versions shared by the device and the server (Phase 6 §52).
 *
 * APP_VERSION          release of the web app (package.json)
 * SYNC_PROTOCOL        shape and meaning of POST /api/sync
 * MIN_SYNC_PROTOCOL    oldest protocol the server still accepts
 * LOCAL_SCHEMA_VERSION IndexedDB schema on the device (src/client/offline/idb.ts)
 *
 * A device outside [MIN_SYNC_PROTOCOL, SYNC_PROTOCOL] is refused with
 * VERSION_MISMATCH before any operation is applied; its queue stays on the
 * device until it is updated. Nothing is converted on the fly.
 */
export const APP_VERSION = "0.20.0";
/** 3 (Phase 20): adds the `sale` operation (offline POS sale). Older devices keep sending 1–2. */
export const SYNC_PROTOCOL = 3;
export const MIN_SYNC_PROTOCOL = 1;
export const LOCAL_SCHEMA_VERSION = 2;
/** Operations per request. A larger queue is sent in several requests. */
export const SYNC_BATCH_MAX = 25;

export type SyncKind = "createCustomer" | "credit" | "payment" | "cashSale" | "reversal" | "sale";
export type SyncResultStatus = "applied" | "replayed" | "rejected";
