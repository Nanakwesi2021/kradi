import type { Locale } from "@/i18n/config";
import { ar } from "./ar";
import { en } from "./en";
import { fr } from "./fr";
import { TEMPLATE_VARS, TEMPLATE_VERSION, type TemplateId, type TemplateSet } from "./types";

export { TEMPLATE_IDS, TEMPLATE_VARS, TEMPLATE_VERSION, type TemplateId } from "./types";
export const TEMPLATES: Record<Locale, TemplateSet> = { en, fr, ar };

export class TemplateError extends Error {}

/**
 * Renders a template in the recipient's language. Every declared variable
 * must be supplied and every placeholder must be filled: a template can never
 * go out with "{{amount}}" or "undefined" in it.
 */
export function renderTemplate(locale: Locale, id: TemplateId | "emailSubject", vars: Record<string, string>): string {
  const required = id === "emailSubject" ? ["shopName"] : TEMPLATE_VARS[id];
  for (const v of required) {
    if (typeof vars[v] !== "string" || vars[v] === "") throw new TemplateError(`template ${id}: missing {{${v}}}`);
  }
  const out = TEMPLATES[locale][id].replace(/\{\{(\w+)\}\}/g, (m, k: string) => {
    if (typeof vars[k] !== "string") throw new TemplateError(`template ${id}: unknown {{${k}}}`);
    return vars[k];
  });
  return out;
}

export const templateVersion = () => TEMPLATE_VERSION;
