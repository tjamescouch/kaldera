/**
 * Think-tag stripping: hybrid reasoning must never appear as the reply.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ThinkTagFilter, splitThinkTags, stripThinkTags } from "../src/think-tags.js";
import { normalizeOpenAiBaseUrl } from "../src/drivers/streaming-openai.js";

describe("think tags", () => {
  it("strips a complete think block from a finished reply", () => {
    const raw = "<think>internal plan about ochre</think>The wall is ochre.";
    assert.strictEqual(stripThinkTags(raw), "The wall is ochre.");
    const split = splitThinkTags(raw);
    assert.strictEqual(split.reasoning, "internal plan about ochre");
    assert.strictEqual(split.visible, "The wall is ochre.");
  });

  it("routes think segments across stream chunk boundaries", () => {
    const filter = new ThinkTagFilter();
    const chunks = ["Hel", "lo <thi", "nk>secret ", "reason</thi", "nk> there."];
    let visible = "";
    let reasoning = "";
    for (const c of chunks) {
      const split = filter.feed(c);
      visible += split.visible;
      reasoning += split.reasoning;
    }
    const flushed = filter.flush();
    visible += flushed.visible;
    reasoning += flushed.reasoning;
    assert.strictEqual(visible, "Hello  there.");
    assert.strictEqual(reasoning, "secret reason");
    assert.doesNotMatch(visible, /<think>/i);
    assert.doesNotMatch(visible, /secret reason/);
  });

  it("treats an unclosed think tag as reasoning, not reply", () => {
    const split = splitThinkTags("before<think>still thinking");
    assert.strictEqual(split.visible, "before");
    assert.strictEqual(split.reasoning, "still thinking");
  });

  it("is case-insensitive", () => {
    assert.strictEqual(stripThinkTags("<THINK>x</THINK>visible"), "visible");
  });
});

describe("local OpenAI base URL", () => {
  it("accepts LM Studio and Ollama /v1 suffixes", () => {
    assert.strictEqual(normalizeOpenAiBaseUrl("http://localhost:1234/v1"), "http://localhost:1234");
    assert.strictEqual(normalizeOpenAiBaseUrl("http://localhost:11434/v1/"), "http://localhost:11434");
    assert.strictEqual(normalizeOpenAiBaseUrl("http://127.0.0.1:11434"), "http://127.0.0.1:11434");
  });
});
