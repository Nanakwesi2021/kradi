/**
 * Input hygiene for the AI layer (Phase 12 §38–§39).
 *
 * The defence against prompt injection is architectural, not a filter: user
 * text can only ever be classified into a closed list of intents, tools are
 * chosen by code from that intent, permissions are checked by code, and
 * numbers come from the database. These helpers add two things: control
 * characters and oversized input are refused, and anything that looks like
 * personal data is removed before text could leave KREDI for a provider.
 */
export const MAX_QUESTION_CHARS = 300;

/** Normalised question: NFKC, Arabic-Indic digits → ASCII, no control or bidi-override characters, collapsed spaces. */
export function cleanQuestion(raw: string): string | null {
  const s = raw
    .normalize("NFKC")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    // C0/C1 controls and bidi overrides/isolates (used to hide instructions).
    .replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || s.length > MAX_QUESTION_CHARS) return null;
  return s;
}

/** What may be sent to a model provider: no digits sequences, phones, emails, references or tokens. */
export function minimiseForProvider(q: string): string {
  return q
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
    .replace(/\+?\d[\d\s.-]{6,}\d/g, "[phone]")
    .replace(/\bK-[A-Z0-9]{6,}\b/gi, "[reference]")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "[token]")
    .replace(/\d+([.,]\d+)?/g, "[n]");
}

/** Phrases typical of injection attempts; only used to label the usage record, never to decide permissions. */
const INJECTION_HINTS = /(ignore (all |the )?(previous|above)|system prompt|you are now|developer mode|reveal|jailbreak|ignore les instructions|تجاهل)/i;
export function looksLikeInjection(q: string): boolean {
  return INJECTION_HINTS.test(q);
}
