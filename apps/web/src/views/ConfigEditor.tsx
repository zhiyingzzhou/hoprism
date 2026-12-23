import { type ComponentProps, lazy } from "react";
import { PageLoader } from "@/components/PageLoader";
import { Textarea } from "@/components/ui/Textarea";

const Code = lazy(() => import("./ConfigCode"));
export function ConfigEditor({
  onFallbackMount,
  ...props
}: ComponentProps<typeof Code> & {
  onFallbackMount?: (field: HTMLTextAreaElement) => void;
}) {
  const fallback = (
    <Textarea
      ref={(field) => {
        if (field) onFallbackMount?.(field);
      }}
      className="h-full min-h-48 font-mono"
      aria-label={props.title}
      defaultValue={props.value === undefined ? props.defaultValue : undefined}
      value={props.value}
      readOnly={props.readOnly}
      onChange={(event) => props.onChange(event.target.value)}
    />
  );
  return (
    <PageLoader errorFallback={fallback}>
      <Code {...props} />
    </PageLoader>
  );
}
