import { lazyDialog } from "@/components/LazyDialog";

export const AuditLogsDialog = lazyDialog(() => import("@/views/settings/AuditLogsDialog"), {
  title: "audit.title",
  height: "workspace",
});
export const ClashCoreDialog = lazyDialog(() => import("@/views/settings/ClashCoreDialog"), {
  title: "cfg.labelClashCore",
  height: "form",
  compact: true,
});
export const KernelListenersDialog = lazyDialog(
  () => import("@/views/settings/KernelListenersDialog"),
  { title: "cfg.kernelListeners", height: "short", compact: true },
);
export const SystemUpdateDialog = lazyDialog(() => import("@/views/settings/SystemUpdateDialog"), {
  title: "systemUpdate.title",
  height: "form",
});
export const ProxyPACDialog = lazyDialog(() => import("@/views/settings/ProxyPACDialog"), {
  title: "cfg.labelPac",
  height: "form",
});
export const PanelSnapshots = lazyDialog(() => import("@/views/PanelSnapshots"), {
  title: (p) => (p.mode === "restore" ? "snapshots.restoreTitle" : "snapshots.title"),
  height: "tall",
});
