import { memo, type ReactNode } from "react";
import type { TextHighlighter } from "../proxies/search";

const previewLength = 512;

function insidePair(text: string, index: number) {
  const unit = text.charCodeAt(index);
  return unit >= 0xdc00 && unit <= 0xdfff;
}

export const LogText = memo(function LogText({
  text,
  expression,
}: {
  text: string;
  expression?: TextHighlighter;
}) {
  if (!expression && text.length <= previewLength) return text;
  const first = expression?.findFirst(text);
  let start = Math.max(0, Math.min(text.length - previewLength, first ? first[0] - 64 : 0));
  if (insidePair(text, start) && start > 0) start--;
  let end = Math.min(text.length, start + previewLength);
  if (insidePair(text, end)) end++;
  const parts: ReactNode[] = [];
  if (start) parts.push("…");
  let cursor = start;
  if (expression) {
    for (const [from, to] of expression.findAll(text, start, end)) {
      if (to > from) {
        parts.push(text.slice(cursor, from), <mark key={from}>{text.slice(from, to)}</mark>);
        cursor = to;
      }
    }
  }
  parts.push(text.slice(cursor, end));
  if (end < text.length) parts.push("…");
  return parts;
});
