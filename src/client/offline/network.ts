/**
 * Network state engine (Phase 6 §4). The browser's online flag is only a
 * hint: a phone can be "online" on a captive portal or a dead 3G link. The
 * state is derived from what actually happened to our own requests.
 *
 * ONLINE        the API answered recently
 * OFFLINE       the device has no network, or the API has been unreachable a while
 * RECONNECTING  the network came back / a request failed; probing the API
 * DEGRADED      the API answers, but slowly or with timeouts / server errors
 *
 * Pure and clock-injected so it can be tested; the React provider feeds it
 * events and renders its state.
 */
export type NetworkState = "online" | "offline" | "reconnecting" | "degraded";

export type NetworkEvent =
  | { type: "browser_online" }
  | { type: "browser_offline" }
  /** an API request got an HTTP answer */
  | { type: "response"; ms: number; serverError?: boolean }
  /** an API request got no answer at all */
  | { type: "network_error" }
  | { type: "timeout" }
  | { type: "probe_ok"; ms: number }
  | { type: "probe_failed" };

export const SLOW_MS = 5_000;
/** Failed probes / requests before "reconnecting" becomes "offline". */
export const OFFLINE_AFTER_FAILURES = 3;
/** Window over which slow answers, timeouts and 5xx make the link "degraded". */
export const DEGRADED_WINDOW_MS = 60_000;
export const DEGRADED_AFTER = 2;

export class NetworkMonitor {
  private _state: NetworkState;
  private failures = 0;
  private bad: number[] = [];

  constructor(
    browserOnline: boolean,
    private readonly now: () => number = Date.now,
  ) {
    this._state = browserOnline ? "online" : "offline";
  }

  get state(): NetworkState {
    return this._state;
  }

  /** Whether sending is worth trying now. */
  get canAttempt(): boolean {
    return this._state !== "offline" || this.failures < OFFLINE_AFTER_FAILURES;
  }

  /** Feeds one observation; returns the new state. */
  apply(e: NetworkEvent): NetworkState {
    const t = this.now();
    this.bad = this.bad.filter((x) => t - x < DEGRADED_WINDOW_MS);
    switch (e.type) {
      case "browser_offline":
        this.failures = OFFLINE_AFTER_FAILURES;
        this._state = "offline";
        break;
      case "browser_online":
        // The radio is back; the API is not proven reachable yet.
        this.failures = 0;
        this._state = "reconnecting";
        break;
      case "network_error":
      case "probe_failed":
        this.failures += 1;
        this._state = this.failures >= OFFLINE_AFTER_FAILURES ? "offline" : "reconnecting";
        break;
      case "timeout":
        this.failures += 1;
        this.bad.push(t);
        this._state = this.failures >= OFFLINE_AFTER_FAILURES ? "offline" : "degraded";
        break;
      case "response":
      case "probe_ok": {
        this.failures = 0;
        const slow = e.ms >= SLOW_MS || (e.type === "response" && e.serverError === true);
        if (slow) this.bad.push(t);
        this._state = this.bad.length >= DEGRADED_AFTER ? "degraded" : "online";
        break;
      }
    }
    return this._state;
  }
}
