/**
 * ocontext adapter: paging round trip and retrieval before a turn.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OContextMemory } from "../src/memory/ocontext/ocontext-memory.js";
import { OContextClient } from "../src/memory/ocontext/client.js";
import type { ChatMessage } from "../src/drivers/types.js";

function msg(role: string, content: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { role, from: role, content, ...extra };
}

describe("ocontext adapter", () => {
  let rootDir: string;

  before(() => {
    rootDir = mkdtempSync(join(tmpdir(), "kaldera-ocontext-"));
  });

  after(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("pages a slab out and loads the same bytes back", async () => {
    const client = new OContextClient({ namespace: "roundtrip", rootDir });
    await client.init();
    const payload = JSON.stringify([
      msg("user", "the ochre wall in the kitchen"),
      msg("assistant", "I remember the ochre wall."),
    ]);
    const archived = await client.call<{ slab_id: string }>("slab_archive", {
      title: "kitchen ochre",
      content: payload,
      tags: ["paged"],
    });
    assert.match(archived.slab_id, /^slab-[a-f0-9]{12}$/);
    const loaded = await client.call<{ content: string; slab_id: string }>("slab_load", {
      slab_id: archived.slab_id,
      max_chars: 262144,
    });
    client.close();
    assert.strictEqual(loaded.slab_id, archived.slab_id);
    assert.strictEqual(loaded.content, payload);
  });

  it("pages working memory out through OContextMemory and restores it", async () => {
    const mem = new OContextMemory({
      systemPrompt: "Ground truths.",
      workingMemoryTokens: 80,
      highRatio: 0.2,
      minRecent: 1,
      rootDir,
      namespace: "pagemem",
    });
    await mem.ready();
    await mem.add(msg("user", "UNIQUEPHRASE_PAGING_ROUNDTRIP the first long turn with padding ".repeat(4)));
    await mem.add(msg("assistant", "noted the first turn"));
    await mem.add(msg("user", "second turn stays recent"));
    const page = await mem.pageOut(1);
    assert.ok(page, "expected a page to be archived");
    const loaded = await mem.ref(page!.id);
    assert.strictEqual(loaded, true);
    const rendered = mem.messages().map((m) => String(m.content)).join("\n");
    mem.close();
    assert.match(rendered, /UNIQUEPHRASE_PAGING_ROUNDTRIP/);
  });

  it("retrieves a paged slab before a turn when the query matches", async () => {
    const mem = new OContextMemory({
      workingMemoryTokens: 10_000,
      highRatio: 0.99,
      minRecent: 1,
      rootDir,
      namespace: "retrieve",
    });
    await mem.ready();
    await mem.add(msg("user", "ZEBRAFISHTOKEN lived in the ceramic bowl on Tuesday"));
    await mem.add(msg("assistant", "the zebrafish in the ceramic bowl"));
    await mem.add(msg("user", "what should we cook tonight"));
    const page = await mem.pageOut(1);
    assert.ok(page, "expected paging to archive the zebrafish turn");

    const before = mem.messages().map((m) => String(m.content)).join("\n");
    assert.doesNotMatch(before, /\[loaded /);

    const loaded = await mem.retrieveBeforeTurn([
      msg("user", "what happened with the ZEBRAFISHTOKEN ceramic bowl"),
    ]);
    const after = mem.messages().map((m) => String(m.content)).join("\n");
    mem.close();
    assert.ok(loaded.length > 0, `expected retrieval to load a slab, got ${JSON.stringify(loaded)}`);
    assert.match(after, /\[loaded /);
    assert.match(after, /ZEBRAFISHTOKEN lived in the ceramic bowl/);
  });
});
