import { Layers, MoreHorizontal, PlugZap, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { Empty } from "@/components/panel/Empty";
import { Button, IconBtn } from "@/components/ui/Button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/DropdownMenu";
import { useI18n } from "@/i18n";
import { useApp } from "@/lib/queries/context";
import { supportsRuntimeSettings } from "@/lib/queries/core";

type ProxyEmptyProps = {
  canImport: boolean;
  hasNodes: boolean;
  error: Error | null;
  onReload: () => void;
  onRestart?: () => void;
  restarting: boolean;
};

export function ProxyEmpty({
  canImport,
  hasNodes,
  error,
  onReload,
  onRestart,
  restarting,
}: ProxyEmptyProps) {
  const { t } = useI18n();
  const title = error
    ? t("ui.proxyEmpty.loadFailed")
    : hasNodes
      ? t("ui.proxyEmpty.noGroups")
      : t("ui.proxyEmpty.noData");
  const description = error ? (
    <span role="alert">{error.message}</span>
  ) : hasNodes ? (
    t("ui.proxyEmpty.nodesLoaded")
  ) : undefined;
  return (
    <Empty
      icon={<Layers />}
      title={title}
      description={description}
      actions={
        <>
          <Button type="button" variant="outline" onClick={onReload}>
            <RefreshCw aria-hidden />
            {t("ui.proxyEmpty.reload")}
          </Button>
          {error || canImport || onRestart ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconBtn label={t("ui.proxyEmpty.moreActions")}>
                  <MoreHorizontal />
                </IconBtn>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" aria-label={t("ui.proxyEmpty.moreActions")}>
                {error && (
                  <DropdownMenuItem asChild>
                    <Link to="/settings?tab=backends">{t("ui.proxyEmpty.checkBackends")}</Link>
                  </DropdownMenuItem>
                )}
                {!error && canImport && (
                  <DropdownMenuItem asChild>
                    <Link to="/profile">{t("ui.proxyEmpty.goToProfiles")}</Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem asChild>
                  <Link to="/logs">{t("ui.proxyEmpty.viewLogs")}</Link>
                </DropdownMenuItem>
                {!error && onRestart && (
                  <DropdownMenuItem disabled={restarting} onSelect={() => onRestart()}>
                    {t("ui.proxyEmpty.restartCore")}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button asChild variant="ghost">
              <Link to="/logs">{t("ui.proxyEmpty.viewLogs")}</Link>
            </Button>
          )}
        </>
      }
    />
  );
}

export function UnlockEmpty() {
  const { backend } = useApp();
  const { t } = useI18n();
  const canSetPorts = supportsRuntimeSettings(backend);
  return (
    <Empty
      icon={<PlugZap />}
      title={t("ui.unlockEmpty.title")}
      description={
        canSetPorts ? t("ui.unlockEmpty.enablePortHint") : t("ui.unlockEmpty.noPortHint")
      }
      actions={
        <>
          {canSetPorts && (
            <Button asChild>
              <Link to="/settings?tab=core&section=ports">{t("ui.unlockEmpty.goToPorts")}</Link>
            </Button>
          )}
          <Button asChild variant={canSetPorts ? "ghost" : "outline"}>
            <Link to="/logs">{t("ui.proxyEmpty.viewLogs")}</Link>
          </Button>
        </>
      }
    />
  );
}
