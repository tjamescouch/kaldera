/**
 * Register built-in memory types.
 */

import { memoryRegistry, type MemoryFactoryConfig } from "./lib/memory-registry.js";
import { SimpleMemory } from "./simple/simple-memory.js";
import { OContextMemory } from "./ocontext/ocontext-memory.js";

memoryRegistry.register({
  type: "simple",
  label: "Simple Memory",
  description: "Unbounded message buffer. No paging. For short conversations.",
  factory: (config: MemoryFactoryConfig) => {
    const mem = new SimpleMemory(config.systemPrompt);
    if (config.provider && config.model) {
      mem.setMeta(config.provider, config.model);
    }
    return mem;
  },
  parameters: [
    { name: "systemPrompt", type: "string", description: "System prompt", required: false },
  ],
});

memoryRegistry.register({
  type: "ocontext",
  label: "OContext Memory",
  description: "Paged context via the ocontext engine: working buffer, lossless slabs, BM25 retrieval.",
  factory: (config: MemoryFactoryConfig) => {
    const mem = new OContextMemory({
      systemPrompt: config.systemPrompt,
      workingMemoryTokens: typeof config.contextTokens === "number" ? config.contextTokens : undefined,
    });
    if (config.provider) mem.setProvider(config.provider);
    if (config.model) mem.setModel(config.model);
    return mem;
  },
  parameters: [
    { name: "systemPrompt", type: "string", description: "System prompt", required: false },
  ],
});
