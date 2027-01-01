/**
 * Search paged ocontext slabs by regex or literal string.
 */
import type { AgentMemory } from "../memory/lib/agent-memory.js";
import { OContextMemory } from "../memory/ocontext/ocontext-memory.js";
import { SensoryMemory } from "../memory/sensory/sensory-memory.js";

function innerMemory(memory: AgentMemory): AgentMemory {
  return memory instanceof SensoryMemory ? memory.getInner() : memory;
}

export function memoryGrepToolDefinition(): any {
  return {
    type: "function",
    function: {
      name: "memory_grep",
      description:
        "Search memory page content by regex or string pattern. " +
        "Returns matching pages with context snippets. Use @@ref('id')@@ to load a matching page.",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: "string",
            description: "Regex pattern or literal string to search for",
          },
          case_insensitive: {
            type: "boolean",
            description: "Case-insensitive matching (default: true)",
          },
          max_results: {
            type: "integer",
            description: "Max pages to return (default: 10)",
          },
        },
        required: ["pattern"],
      },
    },
  };
}

export function executeMemoryGrep(
  args: Record<string, any>,
  memory: AgentMemory,
): string {
  const inner = innerMemory(memory);
  if (!(inner instanceof OContextMemory)) {
    return "Error: memory_grep requires OContextMemory";
  }

  const pattern = args.pattern as string;
  if (!pattern) return "Error: pattern is required";

  const results = inner.grepPages(pattern, {
    caseInsensitive: args.case_insensitive ?? true,
    maxResults: args.max_results ?? 10,
  });

  if (results.length === 0) {
    return `No pages match "${pattern}"`;
  }

  const lines: string[] = [`${results.length} page(s) match "${pattern}":\n`];

  for (const r of results) {
    const status = r.loaded ? "[loaded]" : "";
    lines.push(`${r.pageId} ${status} — ${r.label} (${r.tokens} tok, ${r.matchCount} matches)`);
    for (const snippet of r.snippets) {
      lines.push(`  │ ${snippet}`);
    }
    lines.push("");
  }

  let output = lines.join("\n");
  if (output.length > 6000) {
    output = output.slice(0, 5900) + "\n... (truncated)";
  }

  return output;
}
