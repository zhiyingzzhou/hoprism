import { useApp } from "@/lib/queries/context";
import { useSettings } from "@/lib/queries/settings";
import { sourceKey } from "@/lib/source-identity";
import { ProviderDialog } from "./ProviderDialog";
import { useLatency, useProbeSettings } from "./useLatency";
import type { useProviderRefresh } from "./useProviderRefresh";
import type { RuntimeSources } from "./useRuntimeSources";

export default function SourceDetails({
  runtime,
  focus,
  close,
  refresh,
}: {
  runtime: RuntimeSources;
  focus: string;
  close: () => void;
  refresh: ReturnType<typeof useProviderRefresh>;
}) {
  const { backend } = useApp();
  const settings = useSettings();
  const scope = sourceKey(backend);
  const options = useProbeSettings(settings.data ?? {}, scope);
  const latency = useLatency({
    backend,
    scope,
    ...options,
    nodes: runtime.nodes,
    providers: runtime.providers,
  });
  return (
    <ProviderDialog
      collection={runtime.collection}
      focus={focus}
      close={close}
      latency={latency}
      refresh={refresh}
    />
  );
}
