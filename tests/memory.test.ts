/**
 * Tests for AgentMemory and SimpleMemory.
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import type { ChatMessage } from "../src/drivers/types.js";
import { SimpleMemory } from "../src/memory/simple/simple-memory.js";

function msg(role: string, content: string, from?: string): ChatMessage {
  return { role, content, from: from ?? role };
}

describe("SimpleMemory", () => {
  test("stores messages in order", async () => {
    const mem = new SimpleMemory();
    await mem.add(msg("user", "hello"));
    await mem.add(msg("assistant", "hi"));
    const msgs = mem.messages();
    assert.strictEqual(msgs.length, 2);
    assert.strictEqual(msgs[0].content, "hello");
    assert.strictEqual(msgs[1].content, "hi");
  });

  test("prepends system prompt", async () => {
    const mem = new SimpleMemory("You are helpful.");
    await mem.add(msg("user", "hello"));
    const msgs = mem.messages();
    assert.strictEqual(msgs.length, 2);
    assert.strictEqual(msgs[0].role, "system");
    assert.strictEqual(msgs[0].content, "You are helpful.");
    assert.strictEqual(msgs[1].content, "hello");
  });

  test("empty system prompt is not added", async () => {
    const mem = new SimpleMemory("   ");
    const msgs = mem.messages();
    assert.strictEqual(msgs.length, 0);
  });

  test("addIfNotExists deduplicates", async () => {
    const mem = new SimpleMemory();
    await mem.add(msg("user", "hello"));
    await mem.addIfNotExists(msg("user", "hello"));
    await mem.addIfNotExists(msg("user", "world"));
    const msgs = mem.messages();
    assert.strictEqual(msgs.length, 2);
    assert.strictEqual(msgs[1].content, "world");
  });

  test("messages() returns a copy", async () => {
    const mem = new SimpleMemory();
    await mem.add(msg("user", "hello"));
    const msgs = mem.messages();
    msgs.push(msg("user", "injected"));
    assert.strictEqual(mem.messages().length, 1);
  });

  test("load and save are no-ops", async () => {
    const mem = new SimpleMemory();
    await mem.load("test-id");
    await mem.save("test-id");
  });
});
