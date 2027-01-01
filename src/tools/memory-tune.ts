/**
 * memory_tune is a no-op under ocontext: the engine has no compaction knobs.
 */
export function memoryTuneToolDefinition(): any {
  return {
    type: "function",
    function: {
      name: "memory_tune",
      description: "ocontext has no compaction tuner. Returns a short status note.",
      parameters: {
        type: "object",
        properties: {
          auto_apply: {
            type: "boolean",
            description: "Ignored. ocontext has no tunable compaction parameters.",
          },
        },
        required: [],
      },
    },
  };
}

export async function executeMemoryTune(_args: { auto_apply?: boolean }, _runtimeConfig?: any): Promise<string> {
  return "ocontext has no compaction tuner. Page-out is driven by the working-memory budget; retrieval uses BM25 search over slabs.";
}
