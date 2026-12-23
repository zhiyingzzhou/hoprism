import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Empty } from "@/components/panel/Empty";
import { SearchInput } from "@/components/panel/FilterInput";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { EntryInspector, type NativeDoc, type Resources } from "./Controls";
import { asStr, type DaeOp } from "./doc-helpers";
import { caption, identity, recordKeys } from "./formatters";

export function NativeList({
  op,
  records,
  caps,
}: {
  op: DaeOp;
  records: NativeDoc[];
  caps: Resources;
}) {
  const { t } = useI18n();
  const [term, setTerm] = useState("");
  const [picked, setPicked] = useState<{ key: string; fallback: NativeDoc } | null>(null);
  const container = useRef<HTMLDivElement>(null);

  const rows = useMemo(
    () =>
      term
        ? records.filter((row) =>
            [identity(row, t), caption(op, row, t), row.id, row.src, row.dst]
              .join(" ")
              .toLowerCase()
              .includes(term.toLowerCase()),
          )
        : records,
    [op, records, term, t],
  );
  const rowKeys = useMemo(() => recordKeys(op, rows), [op, rows]);
  const activePicked = picked
    ? (rows.find((_, index) => rowKeys[index] === picked.key) ?? picked.fallback)
    : null;
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => container.current,
    getItemKey: (index) => rowKeys[index] ?? index,
    estimateSize: () => 64,
    overscan: 5,
  });

  return (
    <>
      <div className="tools flush">
        <SearchInput
          wrapperClassName="min-w-44 flex-1"
          aria-label={t("dae.filterListLabel")}
          placeholder={t("dae.filterListPlaceholder")}
          value={term}
          onChangeText={setTerm}
        />
        <Tag tone="primary">{t("dae.itemCount", { count: rows.length })}</Tag>
      </div>
      <ScrollArea viewportRef={container} viewportClassName="table-window">
        {rows.length ? (
          <div style={{ height: list.getTotalSize(), position: "relative" }}>
            {list.getVirtualItems().map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              return (
                <div
                  key={item.key}
                  style={{
                    position: "absolute",
                    insetInline: 0,
                    top: 0,
                    height: item.size,
                    transform: `translateY(${item.start}px)`,
                  }}
                >
                  <Button
                    variant="plain"
                    type="button"
                    className="record w-full text-left"
                    onClick={() =>
                      setPicked({ key: rowKeys[item.index] ?? String(item.index), fallback: row })
                    }
                  >
                    <div className="grow min-w-0">
                      <b className="block truncate">{identity(row, t)}</b>
                      <p className="truncate">{caption(op, row, t) || asStr(row.id)}</p>
                    </div>
                    <ChevronRight size={15} />
                  </Button>
                </div>
              );
            })}
          </div>
        ) : (
          <Empty>{t("dae.noMatches")}</Empty>
        )}
      </ScrollArea>
      {activePicked && (
        <EntryInspector op={op} row={activePicked} caps={caps} dismiss={() => setPicked(null)} />
      )}
    </>
  );
}
