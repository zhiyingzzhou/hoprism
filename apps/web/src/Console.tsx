import { FileQuestion } from "lucide-react";
import { lazy, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link, Navigate, Route, Routes } from "react-router-dom";
import { ConfirmationProvider } from "@/components/Confirmation";
import { lazyDialog } from "@/components/LazyDialog";
import { BasePage } from "@/components/layout/BasePage";
import { LayoutSidebar } from "@/components/layout/LayoutSidebar";
import { LayoutTools } from "@/components/layout/LayoutTools";
import { PageLoader } from "@/components/PageLoader";
import { Empty } from "@/components/panel/Empty";
import { RouteSkeleton } from "@/components/RouteSkeleton";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { I18nProvider, useI18n } from "@/i18n";
import { sourceKey } from "@/lib/backend-sources";
import { isAdminUser } from "@/lib/permissions";
import { AppCtx } from "@/lib/queries/context";
import { dismissNotice, useToast } from "@/lib/toast-store";
import { renderConsoleGateway } from "@/shell/ConsoleGateways";
import { useConsoleController, useConsoleSession } from "@/shell/useConsoleController";

const AccountDialog = lazyDialog(() => import("@/views/AccountDialog"), {
  title: "account.title",
  height: "workspace",
});

const PageSwipe = lazy(() => import("./lib/PageSwipe"));
const CommandMenu = lazyDialog(() => import("@/components/layout/CommandMenu"), {
  title: "ui.command.title",
  height: "command",
  className: "gap-0 p-0",
  showCloseButton: false,
});
const Overview = lazy(() => import("./views/Overview"));
const Connections = lazy(() => import("./views/connections/Connections"));
const Logs = lazy(() => import("./views/Logs"));
const Proxies = lazy(() => import("./views/Proxies"));
const Profiles = lazy(() => import("./views/Profiles"));
const Unlock = lazy(() => import("./views/Unlock"));
const Settings = lazy(() => import("./views/Settings"));
const Rules = lazy(() => import("./views/Rules"));
const Dae = lazy(() => import("./views/Dae"));

function ToastHost() {
  const toast = useToast();
  const { t } = useI18n();
  if (!toast) return null;
  return createPortal(
    <Notice
      floating
      appearance="filled"
      tone={toast.level}
      role={toast.level === "error" ? "alert" : "status"}
      onClose={dismissNotice}
      closeLabel={t("console.closeNotice")}
    >
      {toast.message}
    </Notice>,
    document.body,
  );
}

function NotFoundPage() {
  const { t } = useI18n();
  return (
    <BasePage title={t("app.notFound.title")}>
      <Empty
        icon={<FileQuestion />}
        title={t("app.notFound.title")}
        description={t("app.notFound.description")}
        actions={
          <Button asChild>
            <Link to="/">{t("app.notFound.backOverview")}</Link>
          </Button>
        }
      />
    </BasePage>
  );
}

export default function Console() {
  const session = useConsoleSession();
  return (
    <I18nProvider language={session.lang}>
      <ConfirmationProvider>
        <ConsoleContent {...session} />
        <ToastHost />
      </ConfirmationProvider>
    </I18nProvider>
  );
}
function ConsoleContent(state: ReturnType<typeof useConsoleSession>) {
  const ctrl = useConsoleController(state);
  const [accountOpen, setAccountOpen] = useState(false);
  const activeBackend = ctrl.backend;
  const currentUser = ctrl.session.data?.user ?? null;
  const isAuthenticated = Boolean(ctrl.session.data?.authenticated);
  useEffect(() => {
    if (!isAuthenticated) setAccountOpen(false);
  }, [isAuthenticated]);
  const appCtxValue = useMemo(
    () =>
      activeBackend
        ? {
            backend: activeBackend,
            user: currentUser,
            notice: ctrl.notice,
            selectBackend: ctrl.selectBackend,
          }
        : null,
    [activeBackend, currentUser, ctrl.notice, ctrl.selectBackend],
  );
  const gate = renderConsoleGateway(ctrl);
  if (gate || !activeBackend || !appCtxValue) return gate;

  const {
    collapsed,
    commandOpener,
    commands,
    location,
    mobile,
    nav,
    navOrder,
    navigationTrigger,
    openCommands,
    prefs,
    session,
    setCommands,
    setMobile,
    smallScreen,
    swipeRoot,
    swipe,
    toggleSidebar,
  } = ctrl;
  const { backends, selectBackend } = ctrl;

  return (
    <AppCtx.Provider value={appCtxValue}>
      <div className={`shell${collapsed ? " rail-small" : ""}`}>
        <div className="workspace-rail">
          <div className="rail-surface">
            <LayoutSidebar
              narrow={smallScreen}
              mobile={mobile}
              collapsed={collapsed}
              order={navOrder}
              toggleCollapsed={toggleSidebar}
              openCommands={openCommands}
              closeMobile={() => setMobile(false)}
              restoreNavigationFocus={() =>
                navigationTrigger.current?.focus({ preventScroll: true })
              }
            />
            <LayoutTools
              backend={activeBackend}
              backends={backends.data ?? []}
              compact={collapsed || smallScreen}
              openCommands={openCommands}
              openNavigation={() => setMobile(true)}
              navigationTrigger={navigationTrigger}
              navigationOpen={mobile && smallScreen}
              selectBackend={selectBackend}
              manageBackends={
                isAdminUser(currentUser) ? () => nav("/settings?tab=backends") : undefined
              }
              accountLabel={
                currentUser ? currentUser.displayName || currentUser.username : undefined
              }
              onOpenAccount={session.data?.authenticated ? () => setAccountOpen(true) : undefined}
            />
          </div>
        </div>
        <main ref={swipeRoot} className="content">
          {swipe && (
            <PageLoader fallback={null} errorFallback={null}>
              <PageSwipe {...swipe} />
            </PageLoader>
          )}
          <PageLoader
            key={`${sourceKey(activeBackend)}:${location.pathname}`}
            fallback={
              <RouteSkeleton location={location} backend={activeBackend} settings={prefs.data} />
            }
          >
            <Routes>
              <Route index element={activeBackend.kind === "dae" ? <Dae /> : <Overview />} />
              <Route
                path="proxies"
                element={activeBackend.kind === "dae" ? <Dae /> : <Proxies />}
              />
              <Route path="rules" element={activeBackend.kind === "dae" ? <Dae /> : <Rules />} />
              <Route
                path="connections"
                element={activeBackend.kind === "dae" ? <Dae /> : <Connections />}
              />
              <Route path="logs" element={activeBackend.kind === "dae" ? <Dae /> : <Logs />} />
              <Route path="profile" element={<Profiles />} />
              <Route path="profiles" element={<Navigate replace to="/profile" />} />
              <Route path="chains" element={<Navigate replace to="/proxies?chain=1" />} />
              <Route path="unlock" element={<Unlock />} />
              <Route path="settings" element={<Settings />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </PageLoader>
        </main>
      </div>
      {accountOpen && <AccountDialog close={() => setAccountOpen(false)} />}
      {commands && (
        <CommandMenu
          close={() => setCommands(false)}
          returnFocusTo={commandOpener}
          order={navOrder}
        />
      )}
    </AppCtx.Provider>
  );
}
