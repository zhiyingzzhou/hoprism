import { ArchiveRestore, LogOut, RefreshCw, ShieldAlert } from "lucide-react";
import { lazy } from "react";
import { PageLoader } from "@/components/PageLoader";
import { Empty } from "@/components/panel/Empty";
import { RecoveryView } from "@/components/RecoveryView";
import { Button } from "@/components/ui/Button";
import { WorkspaceBoot } from "@/components/WorkspaceBoot";
import { translate } from "@/i18n/messages";
import { ApiError } from "@/lib/api";
import { isAdminUser } from "@/lib/permissions";
import { startPage } from "@/lib/preferences";
import { logoutPanel } from "@/lib/queries/settings";
import { BootShell } from "./BootShell";
import type { BootSurface } from "./boot-surface";
import { GateFrame } from "./GateFrame";
import { FirstConnectFormSkeleton, LoginGateSkeleton, SetupGateSkeleton } from "./GateSkeletons";
import type { useConsoleController } from "./useConsoleController";

const PanelSnapshots = lazy(() => import("@/views/PanelSnapshots"));
const ControllerForm = lazy(() =>
  import("@/views/ControllerForm").then((mod) => ({ default: mod.ControllerForm })),
);
const SetupGate = lazy(() =>
  import("@/views/SetupGate").then((mod) => ({ default: mod.SetupGate })),
);
const LoginGate = lazy(() =>
  import("@/views/LoginGate").then((mod) => ({ default: mod.LoginGate })),
);

type Controller = ReturnType<typeof useConsoleController>;

/** Renders blocking startup, setup, authentication, recovery, and first-connect gates before the workspace shell mounts. */
export function renderConsoleGateway(ctrl: Controller) {
  const {
    atStartup,
    backend,
    backends,
    bootSurface,
    collapsed,
    nav,
    notice,
    prefs,
    ready,
    rejected,
    restoreOpen,
    restored,
    session,
    setActive,
    setRestoreOpen,
  } = ctrl;
  const lang = ctrl.lang;

  if (!session.data) {
    if (session.isFetching || (!session.isPaused && !session.isError)) {
      return <BootShell surface={bootSurface} collapsed={collapsed} />;
    }
    const originDenied = session.error instanceof ApiError && session.error.code === "FORBIDDEN";
    return (
      <RecoveryView
        standalone
        title={translate(lang, originDenied ? "gate.originDeniedTitle" : "gate.offlineTitle")}
        description={
          originDenied
            ? translate(lang, "gate.originDeniedDesc")
            : session.isPaused || !navigator.onLine
              ? translate(lang, "gate.offlineDescOffline")
              : translate(lang, "gate.offlineDescServer")
        }
        action={translate(lang, "gate.reconnect")}
        onRetry={() => {
          void session.refetch();
        }}
        busy={session.isFetching}
      />
    );
  }
  if (session.data.setupRequired) {
    return (
      <PageLoader fallback={<SetupGateSkeleton />}>
        <SetupGate onInitialized={() => void session.refetch()} />
      </PageLoader>
    );
  }
  if (!session.data.authenticated) {
    return (
      <PageLoader fallback={<LoginGateSkeleton />}>
        <LoginGate />
      </PageLoader>
    );
  }
  if (restored) {
    return (
      <RecoveryView
        standalone
        urgency="status"
        title={translate(lang, "gate.restoredTitle")}
        description={translate(lang, "gate.restoredDesc")}
        action={translate(lang, "gate.restoredAction")}
        onRetry={() => window.location.reload()}
      />
    );
  }
  if (backends.data?.length === 0) {
    if (!isAdminUser(session.data.user)) {
      const userLabel = session.data.user?.displayName || session.data.user?.username || "";
      return (
        <GateFrame
          size="sm"
          title={translate(lang, "gate.noAccessTitle")}
          description={translate(lang, "gate.noAccessDesc", { user: userLabel })}
        >
          <Empty
            icon={<ShieldAlert aria-hidden />}
            title={translate(lang, "gate.noAccessEmptyTitle")}
            description={translate(lang, "gate.noAccessEmptyDesc")}
            actions={
              <>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={backends.isFetching}
                  onClick={() => void backends.refetch()}
                >
                  <RefreshCw
                    className={backends.isFetching ? "motion-safe:animate-spin" : undefined}
                    aria-hidden
                  />
                  {translate(lang, "gate.recheckAccess")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    void logoutPanel().catch((error) => notice(error.message, "error"))
                  }
                >
                  <LogOut aria-hidden />
                  {translate(lang, "nav.logout")}
                </Button>
              </>
            }
          />
        </GateFrame>
      );
    }
    return (
      <>
        <GateFrame
          size="lg"
          title={translate(lang, "gate.connectFirstTitle")}
          description={translate(lang, "gate.connectFirstDesc")}
          footer={
            <>
              <span>{translate(lang, "gate.restoreBackupHint")}</span>
              <Button
                type="button"
                variant="link"
                className="h-auto min-h-7 gap-1 rounded-md px-1 py-0.5 text-xs font-medium"
                onClick={() => setRestoreOpen(true)}
              >
                <ArchiveRestore className="size-3.5" aria-hidden />
                {translate(lang, "gate.restoreBackup")}
              </Button>
            </>
          }
        >
          <PageLoader fallback={<FirstConnectFormSkeleton />}>
            <ControllerForm
              first
              onSaved={() => {
                setActive("primary");
                nav("/");
              }}
            />
          </PageLoader>
        </GateFrame>
        {restoreOpen && (
          <PageLoader fallback={null}>
            <PanelSnapshots mode="restore" close={() => setRestoreOpen(false)} />
          </PageLoader>
        )}
      </>
    );
  }
  if (rejected) {
    return (
      <RecoveryView
        standalone
        urgency="status"
        title={translate(lang, "gate.sourceChangedTitle")}
        description={
          backends.error
            ? translate(lang, "gate.sourceChangedDescError")
            : translate(lang, "gate.sourceChangedDescReload")
        }
        action={translate(lang, "gate.sourceChangedAction")}
        onRetry={() => void backends.refetch()}
        busy={backends.isFetching}
      />
    );
  }
  if (atStartup && ready && (prefs.isLoading || startPage(prefs.data?.start_page) !== "/")) {
    return <WorkspaceBoot collapsed={collapsed} />;
  }
  if (!backend) {
    if (!backends.isFetched && !backends.isError && !backends.isPaused) {
      const discoverySurface: BootSurface =
        bootSurface === "workspace" || bootSurface === "first-connect" ? bootSurface : "pending";
      return <BootShell surface={discoverySurface} collapsed={collapsed} />;
    }
    return (
      <RecoveryView
        standalone
        title={translate(lang, "gate.offlineTitle")}
        description={
          backends.isPaused || !navigator.onLine
            ? translate(lang, "gate.offlineDescOffline")
            : translate(lang, "gate.offlineDescServer")
        }
        action={translate(lang, "gate.reconnect")}
        onRetry={() => {
          void session.refetch().then((res) => {
            if (res.isSuccess) void backends.refetch();
          });
        }}
        busy={backends.isFetching}
      />
    );
  }
  return null;
}
