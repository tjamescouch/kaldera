/**
 * Hermes 4.3 local defaults. LM Studio on this machine serves
 * hermes-4.3-36b at http://127.0.0.1:1234/v1.
 */

export const HERMES_43_WIRE_MODEL = "hermes-4.3-36b";
export const HERMES_43_LMSTUDIO_URL = "http://127.0.0.1:1234";
export const OLLAMA_LOCAL_URL = "http://127.0.0.1:11434";

const HERMES_43_IDS = new Set([
  "hermes",
  "hermes-4.3",
  "hermes4.3",
  "hermes-4.3-36b",
  "nousresearch/hermes-4.3-36b",
]);

export function isHermes43(model: string): boolean {
  return HERMES_43_IDS.has(model.trim().toLowerCase());
}

/** Model id sent to the local OpenAI-compatible server. */
export function wireLocalModel(model: string): string {
  return isHermes43(model) ? HERMES_43_WIRE_MODEL : model;
}

/**
 * Default local base URL. Explicit --base-url is handled by the caller.
 * KALDERA_LOCAL_BASE_URL wins over both Hermes and Ollama defaults.
 */
export function defaultLocalBaseUrl(model: string): string {
  if (process.env.KALDERA_LOCAL_BASE_URL?.trim()) {
    return process.env.KALDERA_LOCAL_BASE_URL.trim();
  }
  return isHermes43(model) ? HERMES_43_LMSTUDIO_URL : OLLAMA_LOCAL_URL;
}
