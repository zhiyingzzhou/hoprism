import { useConfirmation } from "@/components/Confirmation";
import { Issue } from "@/components/panel/Empty";
import { NoProfileEmpty } from "@/components/panel/NoProfileEmpty";
import { ProxyEmpty } from "@/components/panel/ProxyEmpty";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";
import { useProfiles, type useStateInfo } from "@/lib/queries/profiles";

export function EmptyGroups({
  active,
  error,
  hasNodes,
  retry,
  maintenance,
}: {
  active: ReturnType<typeof useStateInfo>;
  error: Error | null;
  hasNodes: boolean;
  retry: () => void;
  maintenance: boolean;
}) {
  const { t } = useI18n();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const checkLibrary = backend.managed && !error && !hasNodes;
  const profiles = useProfiles(false, checkLibrary);
  const ask = useConfirmation();
  const action = useAction();

  if (checkLibrary) {
    if (profiles.error) return <Issue error={profiles.error} />;
    if (!profiles.data) return <NoProfileEmpty loading />;
    if (!profiles.data.length) return <NoProfileEmpty count={0} />;
    if (active.error) return <Issue error={active.error} />;
    if (!active.data) return <NoProfileEmpty count={profiles.data.length} loading />;
    if (!profiles.data.some((profile) => profile.id === active.data.profile))
      return <NoProfileEmpty count={profiles.data.length} />;
  }

  async function restart() {
    if (await ask(t("proxyView.restartCoreConfirm")))
      action.mutate({ run: () => core(backend, "restart"), keys: ["core", "ip-info"] });
  }
  return (
    <ProxyEmpty
      canImport={backend.managed}
      hasNodes={hasNodes}
      error={error}
      onReload={retry}
      onRestart={
        canOp && (backend.kind === "mihomo" || backend.kind === "smart") && maintenance
          ? restart
          : undefined
      }
      restarting={action.isPending}
    />
  );
}
