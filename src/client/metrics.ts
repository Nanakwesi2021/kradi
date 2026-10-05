"use client";

/**
 * Time-to-complete for the core flows (Phase 4 §53): the screen that starts
 * a flow calls markFlowStart; the success path reports the elapsed time.
 * Only durations and flow names leave the phone.
 */
const starts = new Map<string, number>();

export function markFlowStart(flow: "credit" | "payment" | "create_customer"): void {
  starts.set(flow, Date.now());
}

export function flowElapsedMs(flow: string): number | null {
  const s = starts.get(flow);
  if (s === undefined) return null;
  starts.delete(flow);
  return Date.now() - s;
}
