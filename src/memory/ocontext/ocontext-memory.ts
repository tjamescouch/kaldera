/**
 * OContextMemory — Kaldera AgentMemory backed by the ocontext engine.
 *
 * Working conversation stays in the in-process buffer (and session files).
 * Older stretches page out as lossless ocontext slabs under ~/.kaldera/ocontext.
 * Before each turn, BM25 search over those slabs loads relevant pages.
 *
 * Gaps vs former VirtualMemory (kept as adapter behaviour, not ocontext hacks):
 * relational salience (importance keep), page refs, retrieval-before-turn.
 */

import type { ChatMessage } from "../../drivers/types.js";
import { contentToText } from "../../drivers/types.js";
import { AgentMemory, type CompactionHints, type VirtualMemoryStats, type PageDigestEntry } from "../lib/agent-memory.js";
import { saveSession, loadSession, ensureGroDir } from "../../session.js";
import { Logger } from "../../logger.js";
import { OContextClient } from "./client.js";
import {
  IMPORTANCE_KEEP_THRESHOLD,
  estimateTokens,
  serializeMessages,
  deserializeMessages,
  pageLabel,
  maxImportance,
  dominantLane,
  partitionForPaging,
  pageStub,
  loadedPageMessage,
  retrievalQuery,
  type PageRecord,
} from "./paging.js";

export interface OContextMemoryConfig {
  systemPrompt?: string;
  workingMemoryTokens?: number;
  pageSlotTokens?: number;
  minRecent?: number;
  highRatio?: number;
  namespace?: string;
  rootDir?: string;
  sessionId?: string;
}

interface SlabArchiveResult {
  slab_id: string;
  title: string;
  tags: string[];
  bytes: number;
  est_tokens: number;
  created_at: string;
  deduplicated?: boolean;
}

interface SlabLoadResult {
  slab_id: string;
  title: string;
  content: string;
  truncated: boolean;
  total_chars: number;
}

interface SearchHit {
  kind: string;
  id: string;
  title: string;
  score: number;
  preview: string;
}

const PAGE_INDEX_KEY = "page-index";

export class OContextMemory extends AgentMemory {
  private client: OContextClient;
  private pages = new Map<string, PageRecord>();
  private loaded = new Set<string>();
  private unrefHistory = new Set<string>();
  private protectedContents = new Set<string>();
  private workingBudget: number;
  private pageSlotBudget: number;
  private minRecent: number;
  private highRatio: number;
  private provider = "";
  private model = "";
  private paging = false;

  constructor(cfg: OContextMemoryConfig = {}) {
    super(cfg.systemPrompt);
    this.workingBudget = cfg.workingMemoryTokens ?? parseInt(process.env.KALDERA_WORKING_MEMORY_TOKENS ?? "18000", 10);
    this.pageSlotBudget = cfg.pageSlotTokens ?? parseInt(process.env.KALDERA_PAGE_SLOT_TOKENS ?? "18000", 10);
    this.minRecent = cfg.minRecent ?? 4;
    this.highRatio = cfg.highRatio ?? 0.65;
    this.client = new OContextClient({
      namespace: cfg.namespace ?? cfg.sessionId ?? "default",
      rootDir: cfg.rootDir,
    });
  }

  override setProvider(provider: string): void { this.provider = provider; }
  override setModel(model: string): void { this.model = model; }

  async ready(): Promise<void> {
    await this.client.init();
    await this.loadPageIndex();
    await this.refreshKvPrefix();
  }

  async load(id: string): Promise<void> {
    await this.ready();
    const session = loadSession(id);
    if (session) this.messagesBuffer = session.messages;
  }

  async save(id: string): Promise<void> {
    ensureGroDir();
    saveSession(id, this.workingMessages(), {
      id,
      provider: this.provider,
      model: this.model,
      createdAt: new Date().toISOString(),
    });
    await this.persistPageIndex();
  }

  override messages(): ChatMessage[] {
    const base = this.workingMessages();
    const loadedMsgs: ChatMessage[] = [];
    for (const id of this.loaded) {
      const page = this.pages.get(id);
      const content = this.loadedContent.get(id);
      if (page && content !== undefined) loadedMsgs.push(loadedPageMessage(page, content));
    }
    const kvMsg: ChatMessage[] = this.kvPrefix.includes("[KV #")
      ? [{ role: "system", from: "OContext", content: this.kvPrefix }]
      : [];
    const sysCount = base.length > 0 && base[0].role === "system" && base[0].from !== "OContext" ? 1 : 0;
    return [...base.slice(0, sysCount), ...kvMsg, ...loadedMsgs, ...base.slice(sysCount)];
  }

  private loadedContent = new Map<string, string>();
  private pageContents = new Map<string, string>();
  private kvPrefix = "";

  private workingMessages(): ChatMessage[] {
    return this.messagesBuffer.filter((m) => !(m.from === "OContext" && String(m.content).startsWith("[loaded ")));
  }

  protected async onAfterAdd(): Promise<void> {
    if (this.paging) return;
    const used = estimateTokens(this.workingMessages());
    if (used > this.workingBudget * this.highRatio) {
      await this.pageOut();
    }
  }

  override protectMessage(msg: ChatMessage): void {
    this.protectedContents.add(contentToText(msg.content));
  }
  override unprotectMessage(msg: ChatMessage): void {
    this.protectedContents.delete(contentToText(msg.content));
  }
  override clearProtectedMessages(): void {
    this.protectedContents.clear();
  }

  override async compactWithHints(hints: CompactionHints): Promise<string> {
    const before = this.workingMessages().length;
    await this.pageOut(hints.min_recent, hints.importance_threshold);
    const after = this.workingMessages().length;
    return `paged ${before - after} message(s) into ocontext slabs`;
  }

  override async preToolCompact(threshold = 0.8): Promise<boolean> {
    const used = estimateTokens(this.workingMessages());
    if (used / Math.max(1, this.workingBudget) < threshold) return false;
    await this.pageOut();
    return true;
  }

  currentTokenUsage(): number {
    return estimateTokens(this.workingMessages());
  }

  /** Archive older working messages as a lossless slab. */
  async pageOut(minRecent = this.minRecent, importanceThreshold = IMPORTANCE_KEEP_THRESHOLD): Promise<PageRecord | null> {
    await this.ready();
    const { pageOut, keep } = partitionForPaging(this.workingMessages(), {
      minRecent,
      importanceThreshold,
      protectedContents: this.protectedContents,
    });
    if (pageOut.length === 0) return null;

    this.paging = true;
    try {
      const content = serializeMessages(pageOut);
      const label = pageLabel(pageOut).slice(0, 160);
      const importance = maxImportance(pageOut);
      const tags = importance >= IMPORTANCE_KEEP_THRESHOLD ? ["salient"] : ["paged"];
      const archived = await this.client.call<SlabArchiveResult>("slab_archive", {
        title: label,
        content,
        tags,
      });
      const page: PageRecord = {
        id: archived.slab_id,
        label,
        tokens: archived.est_tokens,
        createdAt: archived.created_at,
        messageCount: pageOut.length,
        maxImportance: importance,
        lane: dominantLane(pageOut),
        summary: label,
      };
      this.pages.set(page.id, page);
      this.pageContents.set(page.id, content);
      this.messagesBuffer = [...keep, pageStub(page)];
      if (importance >= IMPORTANCE_KEEP_THRESHOLD) {
        const note = pageOut
          .filter((m) => (m.importance ?? 0) >= IMPORTANCE_KEEP_THRESHOLD)
          .map((m) => `${m.role}: ${contentToText(m.content)}`)
          .join("\n")
          .slice(0, 2000);
        if (note.trim()) {
          try {
            await this.client.call("kv_append", { topic: "salience", content: note, tags: ["salient"] });
            await this.refreshKvPrefix();
          } catch (err) {
            Logger.warn(`[ocontext] salience kv_append failed: ${err}`);
          }
        }
      }
      await this.persistPageIndex();
      Logger.telemetry(`[ocontext] paged ${pageOut.length} message(s) → ${page.id}`);
      return page;
    } finally {
      this.paging = false;
    }
  }

  /** Load a slab into the page slot (@@ref). */
  async ref(id: string): Promise<boolean> {
    await this.ready();
    const slabId = id.startsWith("slab-") ? id : id;
    if (!this.pages.has(slabId) && !/^slab-[a-f0-9]{12}$/.test(slabId)) return false;
    try {
      const loaded = await this.client.call<SlabLoadResult>("slab_load", {
        slab_id: slabId,
        max_chars: 262144,
      });
      this.loaded.add(slabId);
      this.loadedContent.set(slabId, loaded.content);
      this.pageContents.set(slabId, loaded.content);
      this.unrefHistory.delete(slabId);
      if (!this.pages.has(slabId)) {
        this.pages.set(slabId, {
          id: slabId,
          label: loaded.title,
          tokens: Math.ceil(loaded.total_chars / 2.8),
          createdAt: new Date().toISOString(),
          messageCount: deserializeMessages(loaded.content).length,
          maxImportance: 0,
          lane: "mixed",
          summary: loaded.title,
        });
      }
      return true;
    } catch (err) {
      Logger.warn(`[ocontext] ref(${id}) failed: ${err}`);
      return false;
    }
  }

  unref(id: string): void {
    this.loaded.delete(id);
    this.loadedContent.delete(id);
    this.unrefHistory.add(id);
  }

  getActivePageIds(): string[] {
    return [...this.loaded];
  }

  getPages(): PageRecord[] {
    return [...this.pages.values()];
  }

  getPageCount(): number {
    return this.pages.size;
  }

  getUnrefHistory(): Set<string> {
    return this.unrefHistory;
  }

  /**
   * Retrieval before a turn: search ocontext, load matching slabs that
   * the agent has not explicitly unref'd.
   */
  async retrieveBeforeTurn(messages: ChatMessage[] = this.messages()): Promise<string[]> {
    await this.ready();
    const query = retrievalQuery(messages);
    if (!query) return [];
    let hits: SearchHit[] = [];
    try {
      hits = await this.client.call<SearchHit[]>("search", { query, limit: 5 });
    } catch (err) {
      Logger.warn(`[ocontext] search failed: ${err}`);
      return [];
    }
    const loadedIds: string[] = [];
    let slotUsed = 0;
    for (const id of this.loaded) {
      slotUsed += this.pages.get(id)?.tokens ?? 0;
    }
    for (const hit of hits) {
      if (hit.kind !== "slab") continue;
      if (this.unrefHistory.has(hit.id) || this.loaded.has(hit.id)) continue;
      const tokens = this.pages.get(hit.id)?.tokens ?? 0;
      if (slotUsed + tokens > this.pageSlotBudget && this.loaded.size > 0) break;
      const ok = await this.ref(hit.id);
      if (ok) {
        loadedIds.push(hit.id);
        slotUsed += tokens;
      }
      if (loadedIds.length >= 2) break;
    }
    return loadedIds;
  }

  grepPages(pattern: string, opts: { caseInsensitive?: boolean; maxResults?: number } = {}): Array<{
    pageId: string;
    label: string;
    tokens: number;
    matchCount: number;
    snippets: string[];
    loaded: boolean;
  }> {
    const flags = opts.caseInsensitive === false ? "g" : "gi";
    let re: RegExp;
    try {
      re = new RegExp(pattern, flags);
    } catch {
      re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
    }
    const max = opts.maxResults ?? 10;
    const out: Array<{
      pageId: string; label: string; tokens: number; matchCount: number; snippets: string[]; loaded: boolean;
    }> = [];
    for (const page of this.pages.values()) {
      const hay = `${page.label}\n${page.summary}\n${this.pageContents.get(page.id) ?? this.loadedContent.get(page.id) ?? ""}`;
      const matches = hay.match(re);
      if (!matches) continue;
      out.push({
        pageId: page.id,
        label: page.label,
        tokens: page.tokens,
        matchCount: matches.length,
        snippets: [page.summary.slice(0, 160)],
        loaded: this.loaded.has(page.id),
      });
      if (out.length >= max) break;
    }
    return out;
  }

  override getStats(): VirtualMemoryStats {
    const working = this.workingMessages();
    const workingUsed = estimateTokens(working);
    const pageSlotUsed = [...this.loaded].reduce((s, id) => s + (this.pages.get(id)?.tokens ?? 0), 0);
    const digest: PageDigestEntry[] = [...this.pages.values()].map((p) => ({
      id: p.id,
      label: p.label,
      tokens: p.tokens,
      loaded: this.loaded.has(p.id),
      pinned: false,
      summary: p.summary.slice(0, 120),
      createdAt: p.createdAt,
      messageCount: p.messageCount,
      maxImportance: p.maxImportance,
      lane: p.lane,
    }));
    const lanes = ["assistant", "user", "system", "tool"].map((role) => {
      const ms = working.filter((m) => m.role === role);
      return { role, tokens: estimateTokens(ms), count: ms.length };
    });
    return {
      type: "virtual",
      totalMessages: working.length,
      totalTokensEstimate: workingUsed + pageSlotUsed,
      bufferMessages: working.length,
      systemTokens: estimateTokens(working.filter((m) => m.role === "system")),
      workingMemoryBudget: this.workingBudget,
      workingMemoryUsed: workingUsed,
      pageSlotBudget: this.pageSlotBudget,
      pageSlotUsed,
      pagesAvailable: this.pages.size,
      pagesLoaded: this.loaded.size,
      highRatio: this.highRatio,
      compactionActive: this.paging,
      thinkingBudget: null,
      lanes,
      pinnedMessages: working.filter((m) => (m.importance ?? 0) >= IMPORTANCE_KEEP_THRESHOLD).length,
      model: this.model || null,
      pageDigest: digest,
    };
  }

  getPageState(): {
    pages: Record<string, PageRecord>;
    activePageIds: string[];
    loadOrder: string[];
    pinnedPageIds: string[];
    pageRefCount: Record<string, number>;
    unrefHistory: string[];
  } {
    const pages: Record<string, PageRecord> = {};
    for (const [id, p] of this.pages) pages[id] = p;
    return {
      pages,
      activePageIds: [...this.loaded],
      loadOrder: [...this.loaded],
      pinnedPageIds: [],
      pageRefCount: {},
      unrefHistory: [...this.unrefHistory],
    };
  }

  restorePageState(state: { pages?: Record<string, PageRecord>; activePageIds?: string[]; unrefHistory?: string[] }): void {
    if (state.pages) {
      this.pages = new Map(Object.entries(state.pages));
    }
    if (state.activePageIds) {
      for (const id of state.activePageIds) void this.ref(id);
    }
    if (state.unrefHistory) this.unrefHistory = new Set(state.unrefHistory);
  }

  close(): void {
    this.client.close();
  }

  private async persistPageIndex(): Promise<void> {
    const payload = JSON.stringify([...this.pages.values()]);
    if (payload.length > 200_000) return;
    try {
      await this.client.call("pad_set", { key: PAGE_INDEX_KEY, content: payload });
    } catch (err) {
      Logger.warn(`[ocontext] failed to persist page index: ${err}`);
    }
  }

  private async refreshKvPrefix(): Promise<void> {
    try {
      this.kvPrefix = await this.client.call<string>("render_kv_prefix");
    } catch {
      this.kvPrefix = "";
    }
  }

  private async loadPageIndex(): Promise<void> {
    try {
      const view = await this.client.call<{ scratchpad: { registers: Record<string, { content: string }> } }>("view");
      const raw = view.scratchpad.registers[PAGE_INDEX_KEY]?.content;
      if (!raw) return;
      const parsed = JSON.parse(raw) as PageRecord[];
      if (!Array.isArray(parsed)) return;
      for (const p of parsed) {
        if (p && typeof p.id === "string") this.pages.set(p.id, p);
      }
    } catch (err) {
      Logger.debug(`[ocontext] no page index yet: ${err}`);
    }
  }
}

export function isOContextMemory(mem: AgentMemory): mem is OContextMemory {
  return mem instanceof OContextMemory;
}
