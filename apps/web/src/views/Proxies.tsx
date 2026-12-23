import { MoreHorizontal } from "lucide-react";
import {
  type KeyboardEvent,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "react-router-dom";
import { BasePage, PageToolbar } from "@/components/layout/BasePage";
import { PageLoader } from "@/components/PageLoader";
import { Empty, Issue } from "@/components/panel/Empty";
import { ModeSwitch } from "@/components/panel/ModeSwitch";
import { Button, IconBtn } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { type Models, qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { readDeviceValue, writeDeviceValue } from "@/lib/device-settings";
import { usePermissions } from "@/lib/permissions";
import { type ProxyModeConfig, standardProxyMode } from "@/lib/proxy-mode";
import { useAction, useApp } from "@/lib/queries/context";
import {
  type Provider,
  type ProxyNode,
  patchRuntimeConfig,
  supportsRuntimeConfig,
  useCore,
} from "@/lib/queries/core";
import { useStateInfo } from "@/lib/queries/profiles";
import { updatePreferences, useSettings } from "@/lib/queries/settings";
import { publishChain } from "./proxies/chain-ops";
import { EmptyGroups } from "./proxies/EmptyGroups";
import { ProxyGroupsSkeleton, ProxyOptionsSkeleton } from "./proxies/GroupSkeletons";
import { GroupsList } from "./proxies/GroupsList";
import { orderedGroups } from "./proxies/group-model";
import { presetNodes } from "./proxies/members";
import { ProviderButton } from "./proxies/ProviderButton";
import { ProxyOptions } from "./proxies/ProxyOptions";
import { useSearchMatcher } from "./proxies/search";
import { useGroupSelection } from "./proxies/useGroupSelection";
import { useLatency, useProbeSettings } from "./proxies/useLatency";
import "./proxies/groups.css";

const Chains = lazy(() => import("./Chains"));

const emptyNodes: Record<string, ProxyNode> = {},
  emptyProviders: Record<string, Provider> = {},
  emptyPrefs: Models["Preferences"] = {},
  emptySearchOptions = {};
export default function Proxies() {
  const { t } = useI18n();
  const { backend, notice } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    active = useStateInfo(),
    probeAction = useAction(),
    action = useAction(),
    prefAction = useAction(),
    preferences = useSettings();
  const config = useCore<ProxyModeConfig>("config"),
    proxies = useCore<{ proxies: Record<string, ProxyNode> }>("proxies", 15000),
    collections = useCore<{ providers: Record<string, Provider> }>("providers");
  const [params, setParams] = useSearchParams(),
    chainKey = `hoprism.chainMode.${backend.id}`;
  const [chain, setChain] = useState(
      () =>
        backend.managed &&
        canOp &&
        (readDeviceValue(chainKey) === "true" ||
          (params.get("chain") === "1" && readDeviceValue("hoprism.chainHintAck") === "1")),
    ),
    [confirm, setConfirm] = useState(
      () =>
        backend.managed &&
        canOp &&
        params.get("chain") === "1" &&
        !chain &&
        readDeviceValue("hoprism.chainHintAck") !== "1",
    );
  const optionsId = useId(),
    optionsTrigger = useRef<HTMLButtonElement>(null);
  const [options, setOptions] = useState(false),
    [filter, setFilter] = useState(""),
    [folder, setFolder] = useState("");
  const nodes = proxies.data?.proxies ?? emptyNodes,
    providers = collections.data?.providers ?? emptyProviders,
    settings = preferences.data ?? emptyPrefs;
  const mode = standardProxyMode(config.data) ?? "rule",
    scope = JSON.stringify([backend.id, active.data?.profile ?? ""]);
  const hasGroupView = !chain && mode !== "direct";
  const optionsOpen = options && hasGroupView;
  useEffect(() => {
    if (!hasGroupView) setOptions(false);
  }, [hasGroupView]);
  function dismissOptions(event: KeyboardEvent<HTMLElement>) {
    if (
      !optionsOpen ||
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !event.currentTarget.contains(event.target as Node)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    setOptions(false);
    optionsTrigger.current?.focus();
  }
  const groups = useMemo(
    () => orderedGroups(nodes, providers.default, mode),
    [nodes, providers.default, mode],
  );
  const hiddenMap = (
    settings.hiddenGroupMap as Record<string, Record<string, boolean>> | undefined
  )?.[backend.id];
  const hidden = useCallback(
    (group: ProxyNode) =>
      hiddenMap && Object.hasOwn(hiddenMap, group.name)
        ? (hiddenMap[group.name] ?? false)
        : (group.hidden ?? false),
    [hiddenMap],
  );
  const folders = settings.folders as Record<string, string[]> | undefined,
    selectedFolder = optionsOpen && folder ? folders?.[folder] : undefined;
  const term = optionsOpen ? filter.trim() : "",
    match = useSearchMatcher(term, emptySearchOptions, true);
  const nodeSearch = settings.proxySearchMode === "global";
  const visible = useMemo(
    () =>
      groups.filter((group) => {
        if (selectedFolder && !selectedFolder.includes(group.name)) return false;
        if (term) return nodeSearch ? group.all?.some(match.test) : match.test(group.name);
        return settings.manageHiddenGroup === true || !hidden(group);
      }),
    [groups, selectedFolder, term, nodeSearch, match, settings.manageHiddenGroup, hidden],
  );
  const optionsForLatency = useProbeSettings(settings, scope),
    urls = optionsForLatency.groups;
  const latency = useLatency({
    backend,
    ...optionsForLatency,
    nodes,
    providers,
    scope,
  });
  const measure = (run: () => Promise<void>) =>
    probeAction.mutate({ run, success: t("proxyView.latencyComplete"), keys: [] });
  const measureNode = useCallback(
    (run: () => Promise<void>) => {
      void run().catch((error: unknown) => {
        if (error instanceof Error && error.name === "AbortError") return;
        notice(error instanceof Error ? error.message : t("app.delay.probeIncomplete"), "error");
      });
    },
    [notice, t],
  );
  const save = (patch: Models["Preferences"]) =>
    prefAction.mutate({ run: () => updatePreferences(patch), keys: [] });
  const select = useGroupSelection(backend, scope, settings.auto_close_connection === true);
  function enable(on: boolean) {
    setChain(on);
    if (!writeDeviceValue(chainKey, String(on))) notice(t("proxyView.viewPrefWarning"), "warning");
    setConfirm(false);
    if (params.has("chain")) setParams({}, { replace: true });
  }
  function exit() {
    if (!canOp) {
      enable(false);
      return;
    }
    action.mutate({
      run: async () => {
        if (!active.data) throw Error(t("proxyView.activeStateMissing"));
        if (active.data.hops.length)
          await publishChain(backend, active.data.version, active.data.profile, "", []);
        enable(false);
      },
      keys: ["core", "state", "revisions"],
    });
  }
  return (
    <BasePage
      full
      className="proxy-page"
      title={t(chain ? "proxyView.titleChain" : "proxyView.titleGroups")}
      header={
        <PageToolbar className="proxy-toolbar">
          <div className="proxy-mode-actions">
            <ProviderButton
              collection={collections}
              latency={latency}
              settings={settings}
              save={save}
            />
            <ModeSwitch
              size="sm"
              config={config.data}
              disabled={
                !canOp || !config.data?.mode || action.isPending || !supportsRuntimeConfig(backend)
              }
              onChange={(name) =>
                action.mutate({
                  run: () => patchRuntimeConfig(backend, { mode: name }),
                  keys: [],
                })
              }
              chain={
                backend.managed
                  ? {
                      active: chain,
                      disabled: action.isPending || (!chain && !canOp),
                      toggle: () => {
                        if (chain) exit();
                        else if (readDeviceValue("hoprism.chainHintAck") === "1") enable(true);
                        else setConfirm(true);
                      },
                    }
                  : undefined
              }
            />
          </div>
          {hasGroupView && (
            <IconBtn
              size="navigation"
              ref={optionsTrigger}
              className="proxy-options-trigger"
              active={optionsOpen}
              data-tooltip-content={t("proxyView.optionsLabel")}
              label={t("proxyView.optionsButton")}
              aria-expanded={optionsOpen}
              aria-controls={optionsOpen ? optionsId : undefined}
              onClick={() => setOptions((open) => !open)}
              onKeyDown={dismissOptions}
            >
              <MoreHorizontal />
            </IconBtn>
          )}
        </PageToolbar>
      }
    >
      <ModalDialog
        open={confirm}
        title={t("chain.modalTitle")}
        okBtn={t("chain.modalOk")}
        cancelBtn={t("chain.modalCancel")}
        compact
        onClose={() => enable(false)}
        onCancel={() => enable(false)}
        onOk={() => {
          writeDeviceValue("hoprism.chainHintAck", "1");
          enable(true);
        }}
      >
        <p className="text-sm text-muted-foreground">{t("chain.explanation")}</p>
      </ModalDialog>
      <Issue
        error={groups.length || mode === "direct" || chain ? config.error || proxies.error : null}
      />
      {mode === "direct" ? (
        <div className="proxy-mode-empty">{t("proxyView.directMode")}</div>
      ) : chain ? (
        <ScrollArea className="flex-1" viewportClassName="proxy-chain-scroll">
          <PageLoader fallback={null}>
            <Chains
              mode={mode}
              onClose={() => enable(false)}
              latency={latency}
              configuredColumns={settings.proxy_layout_column}
            />
          </PageLoader>
        </ScrollArea>
      ) : (
        <>
          {optionsOpen && (
            <ScrollArea
              className="proxy-options-area"
              viewportClassName="proxy-options"
              viewportProps={{
                id: optionsId,
                role: "complementary",
                "aria-label": t("proxyView.optionsLabel"),
                onKeyDown: dismissOptions,
              }}
            >
              {preferences.data ? (
                <ProxyOptions
                  groups={groups}
                  settings={settings}
                  save={save}
                  nodes={nodes}
                  filter={filter}
                  setFilter={setFilter}
                  valid={match.valid}
                  folder={folder}
                  setFolder={setFolder}
                  latency={latency}
                />
              ) : preferences.error ? (
                <div className="toolbar">
                  <Issue error={preferences.error} />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={preferences.isFetching}
                    onClick={() => {
                      optionsTrigger.current?.focus();
                      void preferences.refetch();
                    }}
                  >
                    {t("common.retry")}
                  </Button>
                </div>
              ) : (
                <ProxyOptionsSkeleton />
              )}
            </ScrollArea>
          )}
          {!proxies.error &&
          !config.error &&
          (config.isLoading || proxies.isLoading || preferences.isLoading) ? (
            <ProxyGroupsSkeleton
              settings={settings}
              groups={proxies.data ? visible : undefined}
              backend={backend.id}
              profile={active.data?.profile ?? ""}
              searching={!!term}
            />
          ) : visible.length > 0 ? (
            <GroupsList
              key={`${scope}:${mode}`}
              backend={backend}
              profile={active.data?.profile ?? ""}
              groups={visible}
              scope={scope}
              mode={mode}
              settings={settings}
              latency={latency}
              urls={urls}
              busy={action.isPending}
              searching={!!term}
              match={nodeSearch && term ? match.test : undefined}
              hidden={hidden}
              select={select}
              measure={measure}
              measureNode={measureNode}
              providersLoading={collections.isLoading}
              save={save}
            />
          ) : groups.length ? (
            <Empty>{t(term ? "proxyView.noMatchingGroups" : "proxyView.noVisibleGroups")}</Empty>
          ) : (
            <ScrollArea className="flex-1" viewportClassName="page-scroll">
              <EmptyGroups
                active={active}
                hasNodes={Object.keys(nodes).some(
                  (name) => name !== "GLOBAL" && !presetNodes.has(name),
                )}
                error={proxies.error || config.error}
                maintenance={settings.maintenance !== false}
                retry={() =>
                  void qc.invalidateQueries({ queryKey: sourceQueryKey("core", backend) })
                }
              />
            </ScrollArea>
          )}
        </>
      )}
    </BasePage>
  );
}
