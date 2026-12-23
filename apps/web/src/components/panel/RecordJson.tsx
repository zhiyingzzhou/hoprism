import { Copy, RotateCw } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { useI18n } from "@/i18n";
import { copyText } from "@/lib/clipboard";
import { useApp } from "@/lib/queries/context";
import { RecordText, recordSegmentSize } from "./RecordText";

const JsonText = memo(function JsonText({ text }: { text: string }) {
  // JSON.stringify emits each object key at the beginning of its own line.
  const tokens = text.split(/^([ \t]*"(?:\\.|[^"\\])*")(?=:)/gm);
  let cursor = 0;
  return (
    <code>
      {tokens.map((token, offset) => {
        const key = `${cursor}:${offset % 2}`;
        cursor += token.length;
        return offset % 2 ? (
          <span key={key} className="inspector-json-key">
            {token}
          </span>
        ) : (
          token
        );
      })}
    </code>
  );
});

export function RecordJson({
  record,
  label,
  live = false,
}: {
  record: unknown;
  label: string;
  live?: boolean;
}) {
  const { notice } = useApp();
  const { t } = useI18n();
  // Keep text selection, scrolling and the copied text stable as new samples arrive.
  const [snapshot, setSnapshot] = useState(record);
  const text = useMemo(() => JSON.stringify(snapshot, null, 2), [snapshot]);
  const pre = useRef<HTMLPreElement>(null);
  const manual = useRef<HTMLTextAreaElement>(null);
  const [manualCopy, setManualCopy] = useState(false);
  useLayoutEffect(() => {
    if (manualCopy) {
      manual.current?.focus();
      manual.current?.setSelectionRange(0, text.length);
    }
  }, [manualCopy, text]);
  async function copy() {
    try {
      await copyText(text);
      notice(t("ui.inspector.copiedRaw"));
    } catch {
      if (text.length > recordSegmentSize) {
        setManualCopy(true);
      } else if (pre.current) {
        window.getSelection()?.selectAllChildren(pre.current);
      }
      notice(t("ui.inspector.manualCopyNotice"), "info");
    }
  }
  if (manualCopy) {
    return (
      <div className="inspector-raw-view">
        <div className="inspector-raw-tools">
          <span>{t("ui.inspector.manualCopyTitle")}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setManualCopy(false)}>
            {t("ui.inspector.backToReader")}
          </Button>
        </div>
        <Textarea
          ref={manual}
          className="inspector-manual-copy"
          aria-label={t("ui.inspector.manualCopyTitle")}
          readOnly
          spellCheck={false}
          wrap="off"
          dir="ltr"
          value={text}
        />
      </div>
    );
  }
  const tools = (
    <div className="inspector-raw-tools">
      <span>{t("ui.inspector.jsonSnapshot")}</span>
      <div>
        {(live || record !== snapshot) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t("ui.inspector.refreshSnapshot")}
            onClick={() => setSnapshot(record)}
          >
            <RotateCw aria-hidden />
            {t("ui.inspector.refresh")}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("ui.inspector.copyRaw")}
          onClick={copy}
        >
          <Copy aria-hidden />
          {t("ui.inspector.copy")}
        </Button>
      </div>
    </div>
  );
  return (
    <div className="inspector-raw-view">
      <RecordText text={text} tools={tools}>
        {(segment) => (
          <section aria-label={label}>
            <pre className="inspector-json" ref={pre} dir="ltr">
              <JsonText text={segment} />
            </pre>
          </section>
        )}
      </RecordText>
    </div>
  );
}
