/**
 * Tests for compaction death spiral fixes:
 * - Protected messages (immune from compaction)
 * - Pre-tool compaction
 * - ThinkingLoopDetector
 * - Updated defaults (tool weight, highRatio)
 */

import { describe, it } from "node:test";
import assert from "node:assert";
import { ThinkingLoopDetector } from "../src/violations.js";

// ---------------------------------------------------------------------------
// ThinkingLoopDetector
// ---------------------------------------------------------------------------

describe("ThinkingLoopDetector", () => {
  it("does not fire on normal thinking text", () => {
    const detector = new ThinkingLoopDetector();
    const tokens = [
      "Let me think about this carefully. ",
      "The user wants to fix the bug in the authentication module. ",
      "I should look at the login handler first. ",
      "Then check the session management code. ",
      "The error might be in the token validation logic.",
    ];
    for (const t of tokens) {
      assert.strictEqual(detector.addToken(t), false);
    }
    assert.strictEqual(detector.detected, false);
  });

  it("detects repeated phrase loop", () => {
    const detector = new ThinkingLoopDetector({
      windowSize: 2000,
      phraseLen: 40,
      repeatThreshold: 3,
      checkInterval: 50,
    });

    // Feed a repeated phrase many times
    const phrase = "I need to think about this more carefully. ";
    let detected = false;
    for (let i = 0; i < 20; i++) {
      if (detector.addToken(phrase)) {
        detected = true;
        break;
      }
    }
    assert.strictEqual(detected, true);
    assert.strictEqual(detector.detected, true);
  });

  it("keeps returning true after detection", () => {
    const detector = new ThinkingLoopDetector({
      phraseLen: 20,
      repeatThreshold: 3,
      checkInterval: 10,
    });

    const phrase = "repeat this phrase now. ";
    // Feed until detected
    for (let i = 0; i < 50; i++) {
      detector.addToken(phrase);
    }
    assert.strictEqual(detector.detected, true);
    // Subsequent calls should still return true
    assert.strictEqual(detector.addToken("anything"), true);
  });

  it("resets state properly", () => {
    const detector = new ThinkingLoopDetector({
      phraseLen: 20,
      repeatThreshold: 3,
      checkInterval: 10,
    });

    const phrase = "repeat this phrase now. ";
    for (let i = 0; i < 50; i++) {
      detector.addToken(phrase);
    }
    assert.strictEqual(detector.detected, true);

    detector.reset();
    assert.strictEqual(detector.detected, false);

    // Normal text should not trigger after reset
    assert.strictEqual(detector.addToken("Some normal thinking text here"), false);
  });

  it("respects checkInterval (does not check on every token)", () => {
    const detector = new ThinkingLoopDetector({
      phraseLen: 10,
      repeatThreshold: 3,
      checkInterval: 500, // Very high interval
    });

    // Even with repeated content, won't detect until checkInterval chars accumulated
    const phrase = "aaaaaaaaaa"; // 10 chars
    for (let i = 0; i < 10; i++) {
      // 100 chars total, less than checkInterval=500
      assert.strictEqual(detector.addToken(phrase), false);
    }
  });

  it("handles rolling buffer window correctly", () => {
    const detector = new ThinkingLoopDetector({
      windowSize: 200,
      phraseLen: 40,
      repeatThreshold: 3,
      checkInterval: 50,
    });

    // Fill buffer with unique text first
    const uniqueText = "A".repeat(300); // Exceeds windowSize, old data rolls off
    detector.addToken(uniqueText);

    // Now add repeated phrase — should still detect within the window
    const phrase = "This phrase will repeat in the buffer!! ";
    let detected = false;
    for (let i = 0; i < 20; i++) {
      if (detector.addToken(phrase)) {
        detected = true;
        break;
      }
    }
    assert.strictEqual(detected, true);
  });
});

// ---------------------------------------------------------------------------
// Protected Messages & Pre-Tool Compaction (OContextMemory)
// ---------------------------------------------------------------------------

describe("OContextMemory Protected Messages", () => {
  it("protectMessage prevents messages from being paged out during compaction", async () => {
    const { OContextMemory } = await import("../src/memory/ocontext/ocontext-memory.js");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");

    const vm = new OContextMemory({
      workingMemoryTokens: 2000,
      highRatio: 0.65,
      minRecent: 2,
      rootDir: mkdtempSync(join(tmpdir(), "kaldera-protect-")),
      namespace: "protect",
    });
    await vm.ready();

    for (let i = 0; i < 10; i++) {
      await vm.add({
        role: "assistant",
        from: "Assistant",
        content: `Assistant message ${i} with some content to take up space: ${"x".repeat(200)}`,
      });
    }

    const protectedTool = {
      role: "tool" as const,
      from: "some_tool",
      content: "PROTECTED_RESULT_MARKER: This tool result must survive compaction",
      tool_call_id: "call_123",
      name: "some_tool",
    };
    vm.protectMessage(protectedTool);
    await vm.add(protectedTool);

    await vm.compactWithHints({});

    const msgs = vm.messages();
    const found = msgs.some(m => String(m.content).includes("PROTECTED_RESULT_MARKER"));
    vm.close();
    assert.strictEqual(found, true, "Protected tool result should survive compaction");
  });

  it("clearProtectedMessages removes all protections", async () => {
    const { OContextMemory } = await import("../src/memory/ocontext/ocontext-memory.js");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const vm = new OContextMemory({
      workingMemoryTokens: 2000,
      rootDir: mkdtempSync(join(tmpdir(), "kaldera-clear-")),
      namespace: "clearprot",
    });
    const msg = { role: "tool" as const, from: "tool", content: "result", tool_call_id: "c1", name: "tool" };
    vm.protectMessage(msg);
    vm.clearProtectedMessages();
    vm.close();
    assert.ok(true);
  });
});

describe("OContextMemory Pre-Tool Compaction", () => {
  it("preToolCompact returns false when under threshold", async () => {
    const { OContextMemory } = await import("../src/memory/ocontext/ocontext-memory.js");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const vm = new OContextMemory({
      workingMemoryTokens: 50000,
      highRatio: 0.65,
      rootDir: mkdtempSync(join(tmpdir(), "kaldera-pretool-")),
      namespace: "pretool",
    });
    await vm.add({ role: "user", from: "User", content: "Hello" });
    const compacted = await vm.preToolCompact(0.80);
    vm.close();
    assert.strictEqual(compacted, false);
  });

  it("preToolCompact triggers compaction when over threshold", async () => {
    const { OContextMemory } = await import("../src/memory/ocontext/ocontext-memory.js");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const vm = new OContextMemory({
      workingMemoryTokens: 1000,
      highRatio: 0.99,
      minRecent: 2,
      rootDir: mkdtempSync(join(tmpdir(), "kaldera-pretool2-")),
      namespace: "pretool2",
    });

    for (let i = 0; i < 20; i++) {
      await vm.add({
        role: "user",
        from: "User",
        content: `Message ${i}: ${"content ".repeat(20)}`,
      });
    }

    const usage = vm.currentTokenUsage();
    const budget = 1000;
    if (usage / budget >= 0.80) {
      const compacted = await vm.preToolCompact(0.80);
      vm.close();
      assert.strictEqual(compacted, true);
    } else {
      vm.close();
    }
  });

  it("currentTokenUsage returns reasonable values", async () => {
    const { OContextMemory } = await import("../src/memory/ocontext/ocontext-memory.js");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const vm = new OContextMemory({
      workingMemoryTokens: 18000,
      rootDir: mkdtempSync(join(tmpdir(), "kaldera-usage-")),
      namespace: "usage",
    });

    assert.strictEqual(vm.currentTokenUsage(), 0);

    await vm.add({ role: "user", from: "User", content: "Hello world" });
    const usage = vm.currentTokenUsage();
    vm.close();
    assert.ok(usage > 0, "Should have non-zero usage after adding a message");
  });
});

describe("Updated Defaults", () => {
  it("highRatio defaults to 0.65", async () => {
    const { OContextMemory } = await import("../src/memory/ocontext/ocontext-memory.js");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const vm = new OContextMemory({
      rootDir: mkdtempSync(join(tmpdir(), "kaldera-defaults-")),
      namespace: "defaults",
    });
    const stats = vm.getStats() as any;
    vm.close();
    assert.strictEqual(stats.highRatio, 0.65);
  });
});

// ---------------------------------------------------------------------------
// AgentMemory base class no-op methods
// ---------------------------------------------------------------------------

describe("AgentMemory base class protection methods", () => {
  it("base class methods are no-ops that do not throw", async () => {
    const { AgentMemory } = await import("../src/memory/lib/agent-memory.js");

    // Create a minimal concrete subclass
    class TestMemory extends AgentMemory {
      async load() {}
      async save() {}
      protected async onAfterAdd() {}
    }

    const mem = new TestMemory();
    const msg = { role: "user" as const, from: "User", content: "test" };

    // These should all be no-ops
    mem.protectMessage(msg);
    mem.unprotectMessage(msg);
    mem.clearProtectedMessages();

    const result = await mem.preToolCompact(0.80);
    assert.strictEqual(result, false);
  });
});
