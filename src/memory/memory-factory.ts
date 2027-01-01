/**
 * Memory instance creation and sensory memory wiring.
 */

import { Logger, C } from "../logger.js";
import { SimpleMemory } from "./simple/simple-memory.js";
import { OContextMemory } from "./ocontext/ocontext-memory.js";
import { SensoryMemory } from "./sensory/sensory-memory.js";
import { createDefaultFactory } from "./sensory/sensory-view-factory.js";
import { spendMeter } from "../spend-meter.js";
import { saveSensoryState, loadSensoryState } from "../session.js";
import { SelfSource } from "./sensory/self-source.js";
import type { AgentMemory } from "./lib/agent-memory.js";
import type { AwarenessSource } from "./sensory/awareness-source.js";
import type { ChatDriver } from "../drivers/types.js";
import type { GroConfig } from "../gro-types.js";
import type { FamiliarityTracker } from "../runtime/familiarity.js";
import type { DejaVuTracker } from "../runtime/deja-vu.js";

export async function createMemory(cfg: GroConfig, _driver: ChatDriver, requestedMode?: string, sessionId?: string): Promise<AgentMemory> {
  const memoryMode = requestedMode ?? process.env.KALDERA_MEMORY ?? "ocontext";

  if (memoryMode === "simple") {
    Logger.telemetry(`${C.cyan("MemoryMode=Simple")} ${C.gray("(KALDERA_MEMORY=simple)")}`);
    const mem = new SimpleMemory(cfg.systemPrompt || undefined);
    mem.setMeta(cfg.provider, cfg.model);
    return mem;
  }

  Logger.telemetry(`${C.cyan("MemoryMode=OContext")} ${C.gray(`workingMemory=${cfg.contextTokens} tokens`)}`);
  const mem = new OContextMemory({
    systemPrompt: cfg.systemPrompt || undefined,
    workingMemoryTokens: cfg.contextTokens,
    sessionId,
    namespace: sessionId,
  });
  mem.setProvider(cfg.provider);
  mem.setModel(cfg.model);
  await mem.ready();
  return mem;
}

/** Dependencies for sensory memory wiring. */
export interface SensoryDeps {
  familiarityTracker: FamiliarityTracker;
  dejaVuTracker: DejaVuTracker;
}

/**
 * Wrap an AgentMemory with SensoryMemory decorator + ContextMapSource.
 * Three-slot camera system:
 *   slot0 = "context" (fill bars, runtime health)
 *   slot1 = "time"    (wall clock, uptime, gap since last spoke)
 *   slot2 = "body"    (her face + felt bodily state — always on, embodiment)
 * Slots are agent-switchable via the @@view('x')@@ marker.
 * Returns the wrapped memory. If wrapping fails, returns the original.
 */
export function wrapWithSensory(inner: AgentMemory, deps: SensoryDeps): AgentMemory {
  try {
    const sensory = new SensoryMemory(inner, { totalBudget: 1400 });
    const factory = createDefaultFactory();
    const memDeps = { memory: inner, spendMeter };

    for (const spec of factory.specs()) {
      sensory.addChannel({
        name: spec.name,
        maxTokens: spec.maxTokens,
        updateMode: spec.updateMode,
        content: "",
        enabled: spec.enabled,
        source: factory.create(spec.name, memDeps),
        width: spec.width,
        height: spec.height,
        viewable: spec.viewable,
      });
    }

    const awarenessSource = sensory.getChannelSource("awareness") as AwarenessSource | undefined;
    if (awarenessSource) {
      awarenessSource.setFamiliarity(deps.familiarityTracker);
      awarenessSource.setDejaVu(deps.dejaVuTracker);
    }

    sensory.setSlot(0, "context");
    sensory.setSlot(1, "time");
    sensory.setSlot(2, "body");
    return sensory;
  } catch (err) {
    Logger.warn(`Failed to initialize sensory memory: ${err}`);
    return inner;
  }
}

/** Unwrap SensoryMemory decorator to get the underlying memory for duck-typed method calls. */
export function unwrapMemory(mem: AgentMemory): AgentMemory {
  return mem instanceof SensoryMemory ? (mem as SensoryMemory).getInner() : mem;
}

/** No-op retained for call-site compatibility (plastic self-modification removed in Kaldera). */
export function injectPlasticSourcePages(_mem: AgentMemory): void {
  /* intentionally empty */
}

/** Capture and save sensory channel state alongside session data. */
export function saveSensorySnapshot(mem: AgentMemory, sessionId: string): void {
  if (!(mem instanceof SensoryMemory)) return;
  const sensory = mem as SensoryMemory;
  const selfSrc = sensory.getChannelSource("self");
  const selfContent = selfSrc && "getContent" in selfSrc
    ? (selfSrc as SelfSource).getContent()
    : "";
  saveSensoryState(sessionId, {
    selfContent,
    channelDimensions: sensory.getChannelDimensions(),
    slotAssignments: [sensory.getSlot(0), sensory.getSlot(1), sensory.getSlot(2)],
  });
}

/** Restore sensory channel state after session load. */
export function restoreSensorySnapshot(mem: AgentMemory, sessionId: string): void {
  if (!(mem instanceof SensoryMemory)) return;
  const state = loadSensoryState(sessionId);
  if (!state) return;
  const sensory = mem as SensoryMemory;
  if (state.selfContent) {
    const selfSrc = sensory.getChannelSource("self");
    if (selfSrc && "setContent" in selfSrc) {
      (selfSrc as SelfSource).setContent(state.selfContent);
    }
  }
  if (state.channelDimensions) {
    sensory.restoreChannelDimensions(state.channelDimensions);
  }
  if (state.slotAssignments) {
    state.slotAssignments.forEach((ch, i) => {
      if (ch) sensory.setSlot(i as 0 | 1 | 2, ch);
    });
  }
  const slots = [sensory.getSlot(0), sensory.getSlot(1), sensory.getSlot(2)];
  if (!slots.includes("body")) {
    sensory.setSlot(2, "body");
  }
  Logger.debug(`Restored sensory state for session ${sessionId}`);
}
