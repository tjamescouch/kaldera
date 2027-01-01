/**
 * Memory report — ocontext status snapshot.
 */
import type { AgentMemory } from "../memory/lib/agent-memory.js";
import { executeMemoryStatus } from "./memory-status.js";

export function memoryReportToolDefinition(): any {
  return {
    type: "function",
    function: {
      name: "memory_report",
      description: "Generate a memory report: paged slabs, loaded pages, and working-set size.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  };
}

export function executeMemoryReport(args: Record<string, any>, memory: AgentMemory): string {
  return executeMemoryStatus(args, memory);
}
