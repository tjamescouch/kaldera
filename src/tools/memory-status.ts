/**
 * Report ocontext-backed memory statistics.
 */
import type { AgentMemory } from "../memory/lib/agent-memory.js";
import { OContextMemory } from "../memory/ocontext/ocontext-memory.js";
import { SensoryMemory } from "../memory/sensory/sensory-memory.js";

function innerMemory(memory: AgentMemory): AgentMemory {
  return memory instanceof SensoryMemory ? memory.getInner() : memory;
}

export function memoryStatusToolDefinition(): any {
  return {
    type: "function",
    function: {
      name: "memory_status",
      description: "Get memory statistics: pages, loaded pages, token usage, context size.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  };
}

export function executeMemoryStatus(_args: Record<string, any>, memory: AgentMemory): string {
  const inner = innerMemory(memory);
  if (!(inner instanceof OContextMemory)) {
    return "Error: memory system is not OContextMemory";
  }

  const stats = inner.getStats();
  const pages = inner.getPages();
  const activePages = inner.getActivePageIds();

  const pageList = pages.length > 0
    ? pages.map(p => `  - ${p.id}: ${p.label} (${p.messageCount} msgs, ${p.tokens} tokens)`).join("\n")
    : "  (none)";

  const activeList = activePages.length > 0
    ? activePages.map(id => `  - ${id}`).join("\n")
    : "  (none)";

  return `OContextMemory Status:

Pages:
  Total: ${inner.getPageCount()}
  Active (loaded): ${activePages.length}

Page Details:
${pageList}

Active Pages:
${activeList}

Working memory: ${stats.workingMemoryUsed}/${stats.workingMemoryBudget} tokens
Page slot: ${stats.pageSlotUsed}/${stats.pageSlotBudget} tokens
Messages: ${stats.totalMessages}`;
}
