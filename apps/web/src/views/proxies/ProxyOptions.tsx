import { Folder, ListFilter, Pencil } from "lucide-react";
import { lazy, type ReactNode, useId, useRef, useState } from "react";
import { Disclosure } from "@/components/Disclosure";
import { PageLoader } from "@/components/PageLoader";
import { Issue } from "@/components/panel/Empty";
import { FieldError } from "@/components/panel/Field";
import { SearchInput } from "@/components/panel/FilterInput";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { useAction } from "@/lib/queries/context";
import { type ProxyNode, useCore } from "@/lib/queries/core";
import {
  closeOldConnections,
  MiscPreferenceControl,
  nodeColumns,
} from "../settings/MiscPreferenceFields";
import { IconSettingsDialog, IconSettingsSkeleton } from "./IconSettingsFrame";
import type { ProxyLatency } from "./useLatency";

const IconSettings = lazy(() => import("./IconSettings"));

function OptionSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/useSemanticElements: option section container labeled by heading
    <div role="group" aria-labelledby={id} className="proxy-option-section">
      <h2 id={id}>{title}</h2>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

type Props = {
  groups: ProxyNode[];
  nodes: Record<string, ProxyNode>;
  settings: Models["Preferences"];
  save: (changes: Models["Preferences"]) => void;
  filter: string;
  setFilter: (value: string) => void;
  valid: boolean;
  folder: string;
  setFolder: (value: string) => void;
  latency: ProxyLatency;
};
export function ProxyOptions({
  groups,
  nodes,
  settings,
  save,
  filter,
  setFilter,
  valid,
  folder,
  setFolder,
  latency,
}: Props) {
  const { t } = useI18n();
  const [iconOpen, setIconOpen] = useState(false),
    [iconBusy, setIconBusy] = useState(false),
    [editing, setEditing] = useState(false),
    [newFolder, setNewFolder] = useState(""),
    [inspected, inspect] = useState("");
  const iconTrigger = useRef<HTMLButtonElement>(null);
  const action = useAction(),
    folders = Object.fromEntries(
      Object.entries(settings.folders ?? {}).filter((entry): entry is [string, string[]] =>
        Array.isArray(entry[1]),
      ),
    ),
    nodeSearch = settings.proxySearchMode === "global";
  const trimmedFolder = newFolder.trim();
  const duplicateFolder = Boolean(trimmedFolder && Object.hasOwn(folders, trimmedFolder));
  const testMode = settings.proxyTestMode === "core" ? "core" : "panel";
  const weights = useCore<{
    weights: Record<string, { Name: string; Rank: string; Weight: number }[]>;
  }>("weights", 30000, !!inspected && nodes[inspected]?.type.toLowerCase() === "smart");
  const trail: string[] = [];
  let current: ProxyNode | undefined = nodes[inspected];
  while (current && !trail.includes(current.name)) {
    trail.push(current.name);
    const next: string | undefined = current.now || current["dialer-proxy"];
    current = next ? nodes[next] : undefined;
  }
  const checkbox = (label: string, key: string, fallback = false) => (
    <label className="proxy-option-check">
      <Checkbox
        checked={(settings[key] ?? fallback) === true}
        onCheckedChange={(checked) => save({ [key]: checked })}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <>
      <OptionSection title={t("proxies.sectionSearch")}>
        <div className="proxy-option-search">
          <SearchInput
            size="sm"
            aria-label={t("proxies.filterLabel")}
            placeholder={
              nodeSearch ? t("proxies.filterPlaceholderNode") : t("proxies.filterPlaceholderGroup")
            }
            value={filter}
            onChangeText={setFilter}
          />
          <Button
            size="sm"
            variant="outline"
            aria-label={t("proxies.toggleSearchMode")}
            aria-pressed={nodeSearch}
            onClick={() => save({ proxySearchMode: nodeSearch ? "group" : "global" })}
          >
            <ListFilter aria-hidden />
            {nodeSearch ? t("proxies.searchByNode") : t("proxies.searchByGroup")}
          </Button>
          <Button
            size="sm"
            variant={editing ? "default" : "outline"}
            onClick={() => setEditing(!editing)}
            aria-expanded={editing}
          >
            <Folder aria-hidden />
            {t("proxies.folders")}
          </Button>
          {Object.keys(folders).length > 0 && (
            <Choice
              aria-label={t("proxies.folders")}
              value={folder}
              onValueChange={(choice) => setFolder(choice)}
              options={[{ value: "", label: t("proxies.allFolders") }, ...Object.keys(folders)]}
            />
          )}
        </div>
        {!valid && (
          <FieldError className="proxy-option-note">{t("proxies.invalidRegex")}</FieldError>
        )}
        {editing && (
          <div className="proxy-option-folders">
            <div className="grid gap-1">
              <div className="flex min-w-0 items-center gap-2">
                <Input
                  className="h-8 max-w-72 font-normal"
                  aria-label={t("proxies.newFolderLabel")}
                  aria-invalid={duplicateFolder || undefined}
                  placeholder={t("proxies.newFolderLabel")}
                  value={newFolder}
                  onChange={(event) => setNewFolder(event.target.value)}
                />
                <Button
                  size="sm"
                  disabled={!trimmedFolder || duplicateFolder}
                  onClick={() => {
                    save({ folders: { [trimmedFolder]: [] } });
                    setNewFolder("");
                  }}
                >
                  {t("proxies.createFolder")}
                </Button>
              </div>
              {duplicateFolder && <FieldError>{t("proxies.duplicateFolder")}</FieldError>}
            </div>
            {Object.entries(folders).map(([name, members]) => (
              <fieldset key={name} className="min-w-0 border-t pt-1">
                <legend>{name}</legend>
                <div className="proxy-option-checks">
                  {groups.map((group) => (
                    <label key={group.name} className="proxy-option-check">
                      <Checkbox
                        checked={members.includes(group.name)}
                        onCheckedChange={() =>
                          save({
                            folders: {
                              [name]: members.includes(group.name)
                                ? members.filter((member) => member !== group.name)
                                : [...members, group.name],
                            },
                          })
                        }
                      />
                      <span>{group.name}</span>
                    </label>
                  ))}
                  <Button
                    size="sm"
                    variant="ghost"
                    tone="destructive"
                    className="justify-self-start"
                    onClick={() => {
                      save({ folders: { [name]: null } });
                      if (name === folder) setFolder("");
                    }}
                  >
                    {t("proxies.deleteFolder")}
                  </Button>
                </div>
              </fieldset>
            ))}
          </div>
        )}
      </OptionSection>
      <OptionSection title={t("proxies.sectionLayout")}>
        <div className="proxy-option-fields">
          <label className="proxy-option-field">
            <span>{nodeColumns.label}</span>
            <MiscPreferenceControl field={nodeColumns} values={settings} change={save} size="sm" />
          </label>
          <label className="proxy-option-field">
            <span>{t("proxies.defaultSort")}</span>
            <Choice
              value={
                settings.proxySort === "delay" || settings.proxySort === "name"
                  ? settings.proxySort
                  : "original"
              }
              onValueChange={(choice) => save({ proxySort: choice })}
              aria-label={t("proxies.defaultSort")}
              options={
                [
                  { value: "original", label: t("proxies.sortOriginal") },
                  { value: "delay", label: t("proxies.sortDelay") },
                  { value: "name", label: t("proxies.sortName") },
                ] as const
              }
            />
          </label>
          <label className="proxy-option-field">
            <span>{t("proxies.toolsPosition")}</span>
            <Choice
              value={settings.proxy_group_tools_position === "left" ? "left" : "right"}
              onValueChange={(choice) => save({ proxy_group_tools_position: choice })}
              aria-label={t("proxies.toolsPosition")}
              options={
                [
                  { value: "right", label: t("proxies.positionRight") },
                  { value: "left", label: t("proxies.positionLeft") },
                ] as const
              }
            />
          </label>
        </div>
      </OptionSection>
      <OptionSection title={t("proxies.sectionDisplay")}>
        <div className="proxy-option-checks">
          {checkbox(t("proxies.twoColumns"), "twoColumnProxyGroup")}
          {checkbox(t("proxies.groupByProvider"), "groupProxiesByProvider")}
          {checkbox(t("proxies.hoverJump"), "enable_hover_jump_navigator", true)}
          {checkbox(t("proxies.manageHidden"), "manageHiddenGroup")}
          {checkbox(t("proxies.hideUnavailable"), "hideUnavailableProxies")}
          <div className="proxy-option-icons">
            {checkbox(t("proxies.showGroupIcon"), "enable_group_icon", true)}
            <Button
              ref={iconTrigger}
              size="sm"
              variant="link"
              className="px-1.5 has-[>svg]:px-1.5"
              aria-label={t("proxies.customIcons")}
              data-tooltip-content={t("proxies.customIcons")}
              onClick={() => setIconOpen(true)}
            >
              <Pencil aria-hidden />
              <span>{t("proxies.customIcons")}</span>
            </Button>
          </div>
        </div>
      </OptionSection>
      <OptionSection title={t("proxies.sectionActions")}>
        <div className="proxy-option-diagnostics">
          <div className="proxy-option-test">
            <label className="proxy-option-field">
              <span>{t("proxies.testMode")}</span>
              <Choice
                value={testMode}
                onValueChange={(choice) => save({ proxyTestMode: choice })}
                aria-label={t("proxies.testMode")}
                options={
                  [
                    { value: "panel", label: t("proxies.testModePanel") },
                    { value: "core", label: t("proxies.testModeCore") },
                  ] as const
                }
              />
            </label>
            <Button
              size="sm"
              variant="outline"
              disabled={action.isPending || !groups.length}
              onClick={() =>
                action.mutate({
                  run: async (signal) => {
                    const failed: string[] = [];
                    for (const group of groups) {
                      signal.throwIfAborted();
                      try {
                        await latency.testGroup(group.name, testMode, undefined, signal);
                      } catch {
                        signal.throwIfAborted();
                        failed.push(group.name);
                      }
                    }
                    signal.throwIfAborted();
                    if (failed.length)
                      throw Error(
                        t("proxies.testAllPartialFail", {
                          groups: failed.join(t("common.listSeparator")),
                        }),
                      );
                  },
                  success: t("proxies.testAllSuccess"),
                  keys: [],
                })
              }
            >
              {t("proxies.testAllGroups")}
            </Button>
          </div>
          <label className="proxy-option-field">
            <span>{t("proxies.activePath")}</span>
            <Choice
              value={inspected}
              onValueChange={(choice) => inspect(choice)}
              aria-label={t("proxies.activePath")}
              options={[
                { value: "", label: t("proxies.selectGroup") },
                ...groups.map((group) => group.name),
              ]}
            />
          </label>
        </div>
        <label className="proxy-option-check">
          <MiscPreferenceControl field={closeOldConnections} values={settings} change={save} />
          <span>{closeOldConnections.label}</span>
        </label>
        {testMode === "core" && <p className="proxy-option-note">{t("proxies.coreBatchNote")}</p>}
        <p className="proxy-option-note empty:hidden" role="status">
          {latency.progress}
        </p>
        {trail.length > 0 && <p className="proxy-option-note">{trail.join(" → ")}</p>}
        {weights.data?.weights?.[inspected]?.length ? (
          <Disclosure title={t("proxies.smartWeightsTitle")}>
            <ol>
              {[...weights.data.weights[inspected]]
                .sort((left, right) => right.Weight - left.Weight)
                .map((item) => (
                  <li key={item.Name}>
                    {item.Name} · {item.Rank} · {item.Weight}
                  </li>
                ))}
            </ol>
          </Disclosure>
        ) : null}
        <Issue error={weights.error} />
      </OptionSection>
      {
        <IconSettingsDialog
          open={iconOpen}
          close={() => setIconOpen(false)}
          busy={iconBusy}
          returnFocusTo={iconTrigger}
        >
          {iconOpen && (
            <PageLoader
              fallback={
                <IconSettingsSkeleton settings={settings} close={() => setIconOpen(false)} />
              }
            >
              <IconSettings
                groups={groups.map((group) => group.name)}
                settings={settings}
                busy={iconBusy}
                setBusy={setIconBusy}
                close={() => setIconOpen(false)}
              />
            </PageLoader>
          )}
        </IconSettingsDialog>
      }
    </>
  );
}
