/**
 * /imagine command: rewrite an idea with the active model, then render.
 */

import type { ChatDriver, ChatMessage } from "../drivers/types.js";
import { stripThinkTags } from "../think-tags.js";
import { ComfyClient, formatImagineError, formatImagineSuccess, openImageIfMac } from "./comfy-client.js";
import { extractRewrittenPrompt, parseImagineCommand } from "./workflow.js";

export { parseImagineCommand };

const REWRITE_SYSTEM =
  "Rewrite the user's idea as one vivid SDXL image prompt. Reply with only the prompt text: subject, setting, light, materials, composition. No quotes, no preamble, no explanation.";

export async function rewriteImagineIdea(
  driver: ChatDriver,
  model: string,
  idea: string,
): Promise<string> {
  const messages: ChatMessage[] = [
    { role: "system", from: "System", content: REWRITE_SYSTEM },
    { role: "user", from: "User", content: idea },
  ];
  try {
    const out = await driver.chat(messages, { model, temperature: 0.7 });
    const visible = stripThinkTags(out.text ?? "");
    return extractRewrittenPrompt(visible, idea);
  } catch {
    return idea;
  }
}

export async function runImagineCommand(
  line: string,
  ctx: { driver: ChatDriver; model: string; client?: ComfyClient },
): Promise<string | null> {
  const parsed = parseImagineCommand(line);
  if (!parsed) return null;
  if (!parsed.idea) return "Usage: /imagine <idea>";

  const prompt = await rewriteImagineIdea(ctx.driver, ctx.model, parsed.idea);
  const client = ctx.client ?? new ComfyClient();
  try {
    const result = await client.render({ prompt });
    openImageIfMac(result.path);
    return `${formatImagineSuccess(result)}\nprompt: ${result.prompt}`;
  } catch (err) {
    return formatImagineError(err);
  }
}
