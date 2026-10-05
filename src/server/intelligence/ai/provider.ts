import "server-only";
import { withBreaker } from "@/server/resilience/breaker";
import { AI_MODELS, MODEL_PRICE_MICROS_PER_MTOK, type AiModel } from "./catalog";

/**
 * Model provider abstraction (Phase 12 §35). KREDI code talks to a
 * `ModelAdapter`; which provider sits behind it is configuration. The adapter
 * only turns text into text: it has no database, no tools and no session.
 *
 * Today one adapter exists (Anthropic Messages API, plain fetch, no SDK). It
 * is used when ANTHROPIC_API_KEY is set; otherwise the provider is NOT
 * CONFIGURED and every AI feature runs on its deterministic path.
 */
export interface ModelRequest {
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs: number;
}
export interface ModelResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}
export interface ModelAdapter {
  provider: string;
  model: string;
  complete(req: ModelRequest): Promise<ModelResponse>;
}

class AnthropicAdapter implements ModelAdapter {
  readonly provider = "anthropic";
  constructor(
    readonly model: AiModel,
    private readonly apiKey: string,
  ) {}
  async complete(req: ModelRequest): Promise<ModelResponse> {
    // Circuit breaker: an AI outage fails fast and the assistant falls back to deterministic answers.
    const res = await withBreaker(`ai:${this.provider}`, async () => {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: this.model, max_tokens: req.maxTokens, system: req.system, messages: [{ role: "user", content: req.user }] }),
        signal: AbortSignal.timeout(req.timeoutMs),
      });
      if (!r.ok && (r.status >= 500 || r.status === 429)) throw new Error(`model_http_${r.status}`);
      return r;
    });
    if (!res.ok) throw new Error(`model_http_${res.status}`);
    const body = (await res.json()) as { content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
    return {
      text: (body.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join(""),
      inputTokens: body.usage?.input_tokens ?? 0,
      outputTokens: body.usage?.output_tokens ?? 0,
    };
  }
}

let testAdapter: ModelAdapter | null | undefined;
/** Tests inject a fake provider (or null for "not configured"); undefined restores the real lookup. */
export function setModelAdapterForTests(a: ModelAdapter | null | undefined) {
  testAdapter = a;
}

export function getModelAdapter(model: string): ModelAdapter | null {
  if (testAdapter !== undefined) return testAdapter;
  if (!(AI_MODELS as readonly string[]).includes(model)) return null;
  const key = process.env.ANTHROPIC_API_KEY;
  return key ? new AnthropicAdapter(model as AiModel, key) : null;
}

/** Provider status for admin pages: name only, never the key or any part of it. */
export function modelProviderStatus(model: string) {
  const a = getModelAdapter(model);
  return a ? { configured: true as const, provider: a.provider, model: a.model } : { configured: false as const, provider: null, model };
}

/** Estimated cost in micro-USD (an estimate from list prices, labelled as such). */
export function estimateCostMicros(model: string, inputTokens: number, outputTokens: number): number {
  const p = MODEL_PRICE_MICROS_PER_MTOK[model as AiModel] ?? { input: 3_000_000, output: 15_000_000 };
  return Math.ceil((inputTokens * p.input + outputTokens * p.output) / 1_000_000);
}
