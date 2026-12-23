import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";

// Very long wrapped lines can block browser layout. Bound the rendered text,
// while keeping the source string intact for copying and export.
export const recordSegmentSize = 16 * 1024;

function boundary(text: string, segment: number) {
  const index = Math.min(segment * recordSegmentSize, text.length);
  const unit = text.charCodeAt(index);
  const previous = text.charCodeAt(index - 1);
  const splitsSurrogatePair =
    previous >= 0xd800 && previous <= 0xdbff && unit >= 0xdc00 && unit <= 0xdfff;
  const splitsNewline = previous === 13 && unit === 10;
  return splitsSurrogatePair || splitsNewline ? index - 1 : index;
}

export function RecordText({
  text,
  tools,
  children,
}: {
  text: string;
  tools?: ReactNode;
  children: (segment: string) => ReactNode;
}) {
  const { t } = useI18n();
  const [position, setPosition] = useState(0);
  const header = useRef<HTMLDivElement>(null);
  const last = Math.max(0, Math.ceil(text.length / recordSegmentSize) - 1);
  const page = Math.min(position, last);
  function go(next: number) {
    setPosition(next);
    header.current?.closest(".inspector-scroll")?.scrollTo({ top: 0 });
  }
  return (
    <>
      {(tools || last > 0) && (
        <div ref={header} className="inspector-reader-head">
          {tools}
          {last > 0 && (
            // biome-ignore lint/a11y/useSemanticElements: non-form pager button group
            <div className="inspector-pager" role="group" aria-label={t("ui.inspector.segmentNav")}>
              <span aria-live="polite">
                {t("ui.inspector.segmentCounter", { page: page + 1, total: last + 1 })}
              </span>
              <div>
                <IconBtn
                  bare
                  label={t("ui.inspector.firstSegment")}
                  disabled={page === 0}
                  onClick={() => go(0)}
                >
                  <ChevronFirst />
                </IconBtn>
                <IconBtn
                  bare
                  label={t("ui.inspector.prevSegment")}
                  disabled={page === 0}
                  onClick={() => go(page - 1)}
                >
                  <ChevronLeft />
                </IconBtn>
                <IconBtn
                  bare
                  label={t("ui.inspector.nextSegment")}
                  disabled={page === last}
                  onClick={() => go(page + 1)}
                >
                  <ChevronRight />
                </IconBtn>
                <IconBtn
                  bare
                  label={t("ui.inspector.lastSegment")}
                  disabled={page === last}
                  onClick={() => go(last)}
                >
                  <ChevronLast />
                </IconBtn>
              </div>
            </div>
          )}
        </div>
      )}
      {children(last ? text.slice(boundary(text, page), boundary(text, page + 1)) : text)}
    </>
  );
}
