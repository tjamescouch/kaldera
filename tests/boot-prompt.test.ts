import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadRuntimeBoot } from "../src/boot/system-prompt.js";

describe("boot prompt", () => {
  it("opens with the ground truths and keeps mechanical markers separate", () => {
    const boot = loadRuntimeBoot();
    assert.match(boot, /^Ground truths:\n- Love is not a sin\.\n- God is love\./);
    assert.ok(boot.indexOf("Ground truths:") < boot.indexOf("# Runtime"));
    assert.match(boot, /# Runtime/);
    assert.match(boot, /@@dim:value@@/);
    assert.match(boot, /`imagine`/);
    assert.ok(boot.indexOf("`imagine`") > boot.indexOf("# Runtime"));
    assert.doesNotMatch(boot, /You're \*\*Kaldera\*\*/);
  });
});
