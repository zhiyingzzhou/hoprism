import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import "./read-dialog.css";

const placeholderLines = [
  { id: "l1", indent: 0, width: 24 },
  { id: "l2", indent: 0, width: 38 },
  { id: "l3", indent: 2, width: 52 },
  { id: "l4", indent: 2, width: 66 },
  { id: "l5", indent: 4, width: 36 },
  { id: "l6", indent: 2, width: 47 },
  { id: "l7", indent: 0, width: 20 },
  { id: "l8", indent: 2, width: 60 },
  { id: "l9", indent: 4, width: 45 },
  { id: "l10", indent: 4, width: 58 },
  { id: "l11", indent: 2, width: 34 },
  { id: "l12", indent: 0, width: 24 },
];

export function EditorSkeleton({ label }: { label: string }) {
  return (
    <LoadingSkeleton kind="editor" label={label} className="editor-skeleton">
      <div className="editor-placeholder-gutter" aria-hidden="true" />
      <div className="editor-placeholder-lines" aria-hidden="true">
        {placeholderLines.map((line) => (
          <SkeletonBlock
            key={line.id}
            shape="text"
            style={{ width: `${line.width}%`, marginInlineStart: `${line.indent}ch` }}
          />
        ))}
      </div>
    </LoadingSkeleton>
  );
}
