/**
 * Hybrid-reasoning think tags (`<think>...</think>`).
 *
 * Pure streaming splitter: visible reply vs reasoning. Used so think
 * segments are never spoken or shown as the reply.
 */

export interface ThinkSplit {
  visible: string;
  reasoning: string;
}

const OPEN = "<think>";
const CLOSE = "</think>";

function indexOfIgnoreCase(hay: string, needle: string): number {
  return hay.toLowerCase().indexOf(needle);
}

/** Longest suffix of `text` that is a proper prefix of `tag` (case-insensitive). */
function partialTagSuffix(text: string, tag: string): number {
  const lower = text.toLowerCase();
  const max = Math.min(text.length, tag.length - 1);
  for (let n = max; n > 0; n--) {
    if (tag.startsWith(lower.slice(-n))) return n;
  }
  return 0;
}

export class ThinkTagFilter {
  private buf = "";
  private inThink = false;

  feed(chunk: string): ThinkSplit {
    this.buf += chunk;
    let visible = "";
    let reasoning = "";

    while (this.buf.length > 0) {
      if (this.inThink) {
        const end = indexOfIgnoreCase(this.buf, CLOSE);
        if (end === -1) {
          const keep = partialTagSuffix(this.buf, CLOSE);
          reasoning += this.buf.slice(0, this.buf.length - keep);
          this.buf = this.buf.slice(this.buf.length - keep);
          break;
        }
        reasoning += this.buf.slice(0, end);
        this.buf = this.buf.slice(end + CLOSE.length);
        this.inThink = false;
      } else {
        const start = indexOfIgnoreCase(this.buf, OPEN);
        if (start === -1) {
          const keep = partialTagSuffix(this.buf, OPEN);
          visible += this.buf.slice(0, this.buf.length - keep);
          this.buf = this.buf.slice(this.buf.length - keep);
          break;
        }
        visible += this.buf.slice(0, start);
        this.buf = this.buf.slice(start + OPEN.length);
        this.inThink = true;
      }
    }

    return { visible, reasoning };
  }

  /** Flush any held partial tag bytes at end of stream. */
  flush(): ThinkSplit {
    const rest = this.buf;
    this.buf = "";
    if (!rest) return { visible: "", reasoning: "" };
    if (this.inThink) return { visible: "", reasoning: rest };
    return { visible: rest, reasoning: "" };
  }
}

/** One-shot strip of think segments from a complete string. */
export function splitThinkTags(text: string): ThinkSplit {
  const filter = new ThinkTagFilter();
  const a = filter.feed(text);
  const b = filter.flush();
  return {
    visible: a.visible + b.visible,
    reasoning: a.reasoning + b.reasoning,
  };
}

export function stripThinkTags(text: string): string {
  return splitThinkTags(text).visible;
}
