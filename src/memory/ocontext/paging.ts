/**
 * Pure paging helpers for the ocontext adapter.
 * Side effects (archive/load/search) stay in OContextMemory.
 */

import type { ChatMessage } from "../../drivers/types.js";
import { contentToText } from "../../drivers/types.js";

export const IMPORTANCE_KEEP_THRESHOLD = 0.7;
export const AVG_CHARS_PER_TOKEN = 2.8;

export interface PageRecord {
  id: string;
  label: string;
  tokens: number;
  createdAt: string;
  messageCount: number;
  maxImportance: number;
  lane: string;
  summary: string;
}

export function estimateTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += contentToText(m.content).length + 32;
  }
  return Math.ceil(chars / AVG_CHARS_PER_TOKEN);
}

export function serializeMessages(messages: ChatMessage[]): string {
  return JSON.stringify(messages);
}

export function deserializeMessages(raw: string): ChatMessage[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((m) => m && typeof m === "object" && typeof m.role === "string") as ChatMessage[];
  } catch {
    return [];
  }
}

export function pageLabel(messages: ChatMessage[]): string {
  const first = messages.find((m) => contentToText(m.content).trim());
  const text = first ? contentToText(first.content).replace(/\s+/g, " ").trim() : "page";
  return text.slice(0, 80) || "page";
}

export function maxImportance(messages: ChatMessage[]): number {
  return messages.reduce((max, m) => Math.max(max, m.importance ?? 0), 0);
}

export function dominantLane(messages: ChatMessage[]): string {
  const counts: Record<string, number> = {};
  for (const m of messages) {
    counts[m.role] = (counts[m.role] ?? 0) + 1;
  }
  let best = "mixed";
  let n = 0;
  for (const [role, c] of Object.entries(counts)) {
    if (c > n) {
      best = role;
      n = c;
    }
  }
  const roles = Object.keys(counts);
  return roles.length > 1 && n < messages.length ? "mixed" : best;
}

/** Split working messages into a page-out prefix and a keep suffix. */
export function partitionForPaging(
  messages: ChatMessage[],
  opts: { minRecent: number; importanceThreshold: number; protectedContents: Set<string> },
): { pageOut: ChatMessage[]; keep: ChatMessage[] } {
  const nonSystem = messages.filter((m) => m.role !== "system" || m.from === "OContext");
  const system = messages.filter((m) => m.role === "system" && m.from !== "OContext");
  const recentStart = Math.max(0, nonSystem.length - opts.minRecent);
  const pageOut: ChatMessage[] = [];
  const keep: ChatMessage[] = [...system];

  for (let i = 0; i < nonSystem.length; i++) {
    const m = nonSystem[i];
    const recent = i >= recentStart;
    const important = (m.importance ?? 0) >= opts.importanceThreshold;
    const prot = opts.protectedContents.has(contentToText(m.content));
    const injected = m.from === "OContext";
    if (recent || important || prot || injected) keep.push(m);
    else pageOut.push(m);
  }
  return { pageOut, keep };
}

export function pageStub(page: PageRecord): ChatMessage {
  return {
    role: "system",
    from: "OContext",
    content: `[paged ${page.id}] ${page.label}`,
  };
}

export function loadedPageMessage(page: PageRecord, content: string): ChatMessage {
  return {
    role: "system",
    from: "OContext",
    content: `[loaded ${page.id}] ${page.label}\n${content}`,
  };
}

/** Last real user text, used as the retrieval query before a turn. */
export function retrievalQuery(messages: ChatMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const text = contentToText(m.content).trim();
    if (!text) continue;
    if (text.startsWith("[SYSTEM]") || text.startsWith("[REBOOT")) continue;
    return text;
  }
  return null;
}
