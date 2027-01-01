/**
 * imagine — render a picture through local ComfyUI.
 */

import { ComfyClient, formatImagineError, formatImagineSuccess, openImageIfMac } from "../imagine/comfy-client.js";
import { parseImagineArgs } from "../imagine/workflow.js";

export const imagineToolDefinition: any = {
  type: "function",
  function: {
    name: "imagine",
    description:
      "Make a picture with local ComfyUI. Give a vivid SDXL prompt. Optional negative prompt. Returns the saved file path under ~/.kaldera/images/.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Vivid SDXL prompt describing the image to make.",
        },
        negative: {
          type: "string",
          description: "Optional negative prompt.",
        },
      },
      required: ["prompt"],
    },
  },
};

export async function executeImagine(
  args: Record<string, unknown>,
  client = new ComfyClient(),
): Promise<string> {
  try {
    const parsed = parseImagineArgs(args);
    const result = await client.render(parsed);
    openImageIfMac(result.path);
    return formatImagineSuccess(result);
  } catch (err) {
    return formatImagineError(err);
  }
}
