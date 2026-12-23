import { onlineManager } from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useConfirmation } from "@/components/Confirmation";
import { items } from "@/components/layout/LayoutSidebar";
import { resolveLanguage, type TranslationKey, usePanelLanguage } from "@/i18n";
import { getCurrentLanguage, translate } from "@/i18n/messages";
import { api, type Backend, qc, value } from "@/lib/api";
import {
  sourceKey,
  sourceQueryKey,
  useBackendChangeEvents,
  useBackends,
  useRejectedSource,
  useRestoredInstallation,
} from "@/lib/backend-sources";
import { readDeviceValue, writeDeviceValue } from "@/lib/device-settings";
import { userCanOperateBackend } from "@/lib/permissions";
import { shortcutPaths, startPage } from "@/lib/preferences";
import {
  ProxyModeCleanupWarning,
  patchRuntimeConfig,
  supportsRuntimeConfig,
} from "@/lib/queries/core";
import {
  reactivateProfile,
  readPublicationState,
  refreshProfileQueries,
} from "@/lib/queries/profiles";
import { updatePreferences, useAuthSession, useSettings } from "@/lib/queries/settings";
import {
  reactivateShortcut,
  shortcutForEvent,
  shortcutList,
  shortcutMode,
  tunShortcut,
  workspaceShortcutIndex,
} from "@/lib/shortcuts";
import { showNotice } from "@/lib/toast-store";
import { canToggleTun, confirmTunToggle, readTunStatus, setTunEnabled } from "@/lib/tun-control";
import { useMediaQuery } from "@/lib/useMediaQuery";

import { usePanelAppearance } from "@/lib/usePanelAppearance";
import { readInitialBootSurface } from "./boot-surface";

export function useConsoleSession() {
  const session = useAuthSession();
  const authReady = Boolean(session.data?.authenticated);
  const prefs = useSettings(authReady);
  const lang = usePanelLanguage(
    prefs.data ? resolveLanguage(prefs.data.language) : getCurrentLanguage(),
  );
  return { session, authReady, prefs, lang };
}
export function useConsoleController({
  session,
  authReady,
  prefs,
  lang,
}: ReturnType<typeof useConsoleSession>) {
  const ask = useConfirmation();
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [bootSurface] = useState(readInitialBootSurface);
  const [active, setActive] = useState(() => readDeviceValue("hoprism.backend") || "primary");
  const [mobile, setMobile] = useState(false);
  const [commands, setCommands] = useState(false);
  const nav = useNavigate();
  const location = useLocation();
  const [initialRoot, setInitialRoot] = useState(() =>
    location.pathname === "/" && !location.search && !location.hash ? location.key : null,
  );
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const commandOpener = useRef<HTMLElement | null>(null);
  const runtimeShortcut = useRef<AbortController | null>(null);

  const openCommands = (trigger?: HTMLButtonElement) => {
    const focused = document.activeElement;
    commandOpener.current = trigger ?? (focused instanceof HTMLElement ? focused : null);
    setCommands(true);
  };
  const notice = showNotice;

  const backends = useBackends(authReady);
  useBackendChangeEvents();

  const backend = backends.data?.find((b) => b.id === active) || backends.data?.[0];
  const rejected = useRejectedSource(backend);
  const restored = useRestoredInstallation();
  useEffect(() => {
    if (backend && backend.id !== active) {
      setActive(backend.id);
      writeDeviceValue("hoprism.backend", backend.id);
    }
  }, [active, backend]);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => translate(lang, key, vars),
    [lang],
  );
  const ready = Boolean(backend) && !rejected;
  const runtimeSource = backend && !rejected && !restored ? sourceKey(backend) : null;
  const lastRuntimeSource = useRef(runtimeSource);

  useEffect(() => {
    if (lastRuntimeSource.current !== runtimeSource) {
      lastRuntimeSource.current = runtimeSource;
      runtimeShortcut.current?.abort();
    }
  }, [runtimeSource]);
  useEffect(() => () => runtimeShortcut.current?.abort(), []);

  const atStartup = initialRoot !== null && initialRoot === location.key;
  useEffect(() => {
    if (initialRoot === null || (atStartup && (!ready || prefs.isPending))) return;
    setInitialRoot(null);
    const path = startPage(prefs.data?.start_page);
    if (atStartup && path !== "/") nav(path, { replace: true });
  }, [atStartup, initialRoot, nav, prefs.data?.start_page, prefs.isPending, ready]);

  const [initialCompact] = useState(() => document.documentElement.dataset.shellRail === "compact");
  const collapsed = prefs.data
    ? (prefs.data.collapse_navbar ?? readDeviceValue("hoprism.navCollapsed") === "true") === true
    : initialCompact;
  const navOrder = shortcutPaths(prefs.data?.menuOrder);
  const smallScreen = useMediaQuery("(max-width: 767.98px)");
  const swipeRoot = useRef<HTMLElement>(null);
  const swipe =
    ready && smallScreen && prefs.data?.swipeInPages !== false
      ? {
          root: swipeRoot,
          paths: navOrder,
          connectionTabs: backend?.kind !== "dae" && prefs.data?.swipeInTabs === true,
        }
      : null;

  const selectBackend = useCallback(
    (id: string) => {
      setActive(id);
      if (!writeDeviceValue("hoprism.backend", id))
        showNotice(translate(lang, "console.backendSavedWarning"), "warning");
    },
    [lang],
  );

  function toggleSidebar() {
    if (smallScreen) setMobile((open) => !open);
    else
      void updatePreferences({ collapse_navbar: !collapsed }).catch((error) =>
        notice(error.message, "error"),
      );
  }

  usePanelAppearance(prefs.data);
  const confirmImport = useEffectEvent((signal: AbortSignal) =>
    ask(translate(lang, "console.managedPrefsPrompt"), signal),
  );

  useEffect(() => {
    const address = readDeviceValue("hoprism.autoSettingsUrl");
    if (!ready || !address) return;
    const controller = new AbortController();
    void (async () => {
      const { fromAddress } = await import("@/views/preference-import");
      const settings = await fromAddress(address, controller.signal);
      if (controller.signal.aborted) return;
      const fingerprint = JSON.stringify(settings);
      if (readDeviceValue("hoprism.importedPrefs") === fingerprint) return;
      if ((await confirmImport(controller.signal)) && !controller.signal.aborted) {
        await value(api.PUT("/settings", { body: settings, signal: controller.signal }));
        await qc.invalidateQueries({ queryKey: ["settings"] });
      }
      if (!controller.signal.aborted) writeDeviceValue("hoprism.importedPrefs", fingerprint);
    })().catch((error) => {
      if (!controller.signal.aborted) notice(error.message, "error");
    });
    return () => controller.abort();
  }, [ready]);

  const chosen = items.find((i) => i.path === location.pathname);

  const hasPreferences = Boolean(prefs.data);
  useEffect(() => {
    if (!hasPreferences) return;
    writeDeviceValue("hoprism.shellRail", String(collapsed));
  }, [hasPreferences, collapsed]);

  useEffect(() => {
    const titleLabel = chosen
      ? t(`nav.${chosen.path}` as TranslationKey)
      : t("console.titleSuffix");
    document.title = `${titleLabel} · Hoprism`;
  }, [chosen, t]);

  const lastPath = useRef(location.pathname);
  useEffect(() => {
    if (lastPath.current !== location.pathname) {
      lastPath.current = location.pathname;
      setMobile(false);
    }
  }, [location.pathname]);

  useEffect(() => {
    if (!smallScreen) setMobile(false);
  }, [smallScreen]);

  async function runRuntimeShortcut(target: Backend, action: string) {
    if (runtimeShortcut.current) return;
    const controller = new AbortController();
    runtimeShortcut.current = controller;
    const { signal } = controller;
    try {
      const mode = shortcutMode(action);
      if (mode) {
        if (!supportsRuntimeConfig(target)) throw Error(t("console.unsupportedModeSwitch"));
        await patchRuntimeConfig(target, { mode }, signal);
        return;
      }
      if (action === reactivateShortcut) {
        if (!target.managed) throw Error(t("console.unsupportedPublish"));
        const live = await readPublicationState(target, signal);
        if (signal.aborted) return;
        await reactivateProfile(target, live, signal);
        if (signal.aborted) return;
        await refreshProfileQueries(target);
        if (!signal.aborted) notice(t("console.profileActivated"));
        return;
      }
      const state = await readTunStatus(target, signal);
      if (!canToggleTun(state)) throw Error(state.message);
      const enable = !state.enabled;
      if ((await confirmTunToggle(ask, enable, signal)) && !signal.aborted)
        await setTunEnabled(target, enable, signal);
    } catch (error) {
      if (!signal.aborted) {
        if (action === reactivateShortcut)
          void qc.invalidateQueries({ queryKey: sourceQueryKey("state", target) });
        notice(
          (error as Error).message,
          error instanceof ProxyModeCleanupWarning ? "warning" : "error",
        );
      }
    } finally {
      if (runtimeShortcut.current === controller) runtimeShortcut.current = null;
    }
  }

  const onShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (
      !backend ||
      rejected ||
      restored ||
      prefs.data?.shortcuts === false ||
      e.defaultPrevented ||
      e.isComposing ||
      e.repeat
    )
      return;
    const chord = shortcutForEvent(e);
    const action = shortcutList(navOrder, prefs.data?.keyboardShortcuts).find(
      (item) => item.key && item.key === chord,
    )?.action;
    if (mobile && smallScreen) {
      if (action === "sidebar:toggle" && !document.querySelector('[role="menu"]')) {
        e.preventDefault();
        setMobile(false);
      }
      return;
    }
    if (
      document.querySelector(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
      ) ||
      (e.target instanceof HTMLElement &&
        (e.target.isContentEditable ||
          e.target.closest("input,textarea,select,[role=combobox],[role=textbox]")))
    )
      return;
    if (action) {
      e.preventDefault();
      if (action.startsWith("page:")) nav(navOrder[Number(action.slice(5)) - 1]);
      else if (action === "sidebar:toggle") toggleSidebar();
      else if (action === "proxies:toggle-manage-hidden-group")
        void updatePreferences({
          manageHiddenGroup: prefs.data?.manageHiddenGroup !== true,
        }).catch((error) => notice(error.message, "error"));
      else if (shortcutMode(action) || action === tunShortcut || action === reactivateShortcut) {
        if (userCanOperateBackend(session.data?.user, backend.id))
          void runRuntimeShortcut(backend, action);
      } else {
        const list = backends.data;
        if (list && list.length > 1) {
          const index = list.findIndex((item) => item.id === backend.id);
          const next =
            list[(index + (action === "backend:next" ? 1 : -1) + list.length) % list.length];
          if (next) selectBackend(next.id);
        }
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openCommands();
    } else {
      const wsIndex = workspaceShortcutIndex(e);
      if (wsIndex !== null) {
        e.preventDefault();
        nav(shortcutPaths(prefs.data?.shortcutPaths)[wsIndex]);
      }
    }
  });

  useEffect(() => {
    const key = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  const onOnline = useEffectEvent(() => {
    onlineManager.setOnline(true);
    if (!session.data && (session.isPaused || session.isError)) void session.refetch();
    else if (authReady && !backend && (backends.isPaused || backends.isError))
      void backends.refetch();
  });

  useEffect(() => {
    const handleOnline = () => onOnline();
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, []);

  return {
    atStartup,
    backend,
    backends,
    bootSurface,
    collapsed,
    commandOpener,
    commands,
    location,
    lang,
    mobile,
    nav,
    navOrder,
    navigationTrigger,
    notice,
    openCommands,
    prefs,
    ready,
    rejected,
    restoreOpen,
    restored,
    selectBackend,
    session,
    setActive,
    setCommands,
    setMobile,
    setRestoreOpen,
    smallScreen,
    swipeRoot,
    swipe,
    toggleSidebar,
  };
}
