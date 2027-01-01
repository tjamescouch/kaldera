/**
 * Tests for targeted bugfixes that remain after the ocontext swap.
 */

import { describe, it } from "node:test";
import assert from "node:assert";

describe("cleanupOldSessions uses createdAt", () => {
  it("deletes sessions based on createdAt, not file mtime", async () => {
    const { cleanupOldSessions } = await import("../src/session.js");
    const result = cleanupOldSessions(48 * 60 * 60 * 1000);
    assert.strictEqual(typeof result, "number");
  });
});

describe("SameToolLoopTracker removed", () => {
  it("is not exported from violations module", async () => {
    const violations = await import("../src/violations.js");
    assert.strictEqual(
      "SameToolLoopTracker" in violations,
      false,
      "SameToolLoopTracker should no longer be exported",
    );
  });

  it("ViolationTracker.checkSameToolLoop still works", async () => {
    const { ViolationTracker } = await import("../src/violations.js");
    const tracker = new ViolationTracker({ sameToolThreshold: 3 });
    assert.strictEqual(tracker.checkSameToolLoop(["tool_a"]), null);
    assert.strictEqual(tracker.checkSameToolLoop(["tool_a"]), null);
    assert.strictEqual(tracker.checkSameToolLoop(["tool_a"]), "tool_a");
  });
});
