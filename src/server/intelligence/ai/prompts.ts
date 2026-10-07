/**
 * Prompt versions (Phase 18 §53). Every prompt that can reach a model provider
 * has a version recorded on each usage row (`ai_usage_events.prompt_version`)
 * and a content hash in the registry; tests/phase18 fails when the text
 * changes without a new version here and in src/server/intelligence/registry.ts.
 */
export const CLASSIFIER_PROMPT_VERSION = "classifier-prompt/1";
