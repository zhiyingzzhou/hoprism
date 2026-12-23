import { useState } from "react";
import { Disclosure } from "@/components/Disclosure";
import { Empty, Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { Panel } from "@/components/panel/Panel";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { api, qc, value } from "@/lib/api";
import { useApp } from "@/lib/queries/context";
import { useWorkspace } from "@/lib/queries/settings";
import { anchor, helpText } from "./settings/catalog";
import { WorkspaceFieldsSkeleton } from "./settings/SettingsSkeleton";
import { useSettingFocus } from "./settings/useSettingFocus";

export default function WorkspaceAccess({ section }: { section: string | null }) {
  const { t } = useI18n();
  const workspace = useWorkspace(),
    { notice } = useApp();
  const [hosts, setHosts] = useState<string | null>(null),
    [revokeError, setRevokeError] = useState<Error | null>(null),
    [sourcesError, setSourcesError] = useState<Error | null>(null),
    [busy, setBusy] = useState(false);
  useSettingFocus(Boolean(workspace.data) && (section === "sources" || section === "fakeIP"));
  if (!workspace.data)
    return (
      <Panel title={t("cfg.sourcesPanelTitle")}>
        {workspace.isLoading ? (
          <WorkspaceFieldsSkeleton section={section} />
        ) : (
          <div className="stack">
            <Issue error={workspace.error} />
            <Button variant="outline" onClick={() => void workspace.refetch()}>
              {t("cfg.sourcesReload")}
            </Button>
          </div>
        )}
      </Panel>
    );
  return (
    <Panel title={t("cfg.sourcesPanelTitle")} bodyClassName="stack">
      <Disclosure
        defaultOpen={section === "fakeIP"}
        triggerId={anchor("fakeIP")}
        title={
          workspace.data?.fakeIPHosts.length
            ? t("cfg.fakeIpHostsCount", { count: workspace.data.fakeIPHosts.length })
            : t("cfg.labelFakeIp")
        }
      >
        <div className="stack">
          <p className="text-xs leading-relaxed text-muted-foreground">{helpText.fakeIP}</p>
          {workspace.data.fakeIPHosts.length > 0 ? (
            <InsetList aria-label={t("cfg.labelFakeIp")}>
              {workspace.data.fakeIPHosts.map((host) => (
                <InsetListItem key={host}>
                  <span className="min-w-0 flex-1 break-all font-mono text-sm font-medium text-foreground">
                    {host}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    tone="destructive"
                    disabled={busy}
                    aria-label={t("cfg.revokeHostAria", { host })}
                    onClick={async () => {
                      setBusy(true);
                      setRevokeError(null);
                      try {
                        await value(
                          api.DELETE("/workspace/fake-ip-hosts/{host}", {
                            params: { path: { host } },
                          }),
                        );
                        await qc.invalidateQueries({ queryKey: ["workspace"] });
                        notice(t("cfg.revokedFakeIp", { host }));
                      } catch (failure) {
                        setRevokeError(failure as Error);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {t("cfg.revoke")}
                  </Button>
                </InsetListItem>
              ))}
            </InsetList>
          ) : (
            <Empty size="compact">{helpText.noFakeIP}</Empty>
          )}
        </div>
      </Disclosure>
      <Disclosure defaultOpen={section === "sources"} title={t("cfg.labelSources")}>
        <ValidatedForm
          className="stack"
          serverError={sourcesError}
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setSourcesError(null);
            try {
              await value(
                api.PUT("/workspace", {
                  body: {
                    trustedSourceHosts: (
                      hosts ??
                      workspace.data?.trustedSourceHosts.join(", ") ??
                      ""
                    )
                      .split(/[,，\s]+/)
                      .filter(Boolean),
                  },
                }),
              );
              await qc.invalidateQueries({ queryKey: ["workspace"] });
              setHosts(null);
              notice(t("cfg.sourcesSaved"));
            } catch (failure) {
              setSourcesError(failure as Error);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field name="hosts" label={t("cfg.trustedSourceHosts")} layout="stacked">
            <Input
              id={anchor("sources")}
              placeholder={t("cfg.trustedSourceHostsPlaceholder")}
              value={hosts ?? workspace.data?.trustedSourceHosts.join(", ") ?? ""}
              onChange={(event) => {
                setHosts(event.target.value);
                setSourcesError(null);
              }}
            />
          </Field>
          <p className="text-xs leading-relaxed text-muted-foreground">{helpText.sources}</p>
          <FormIssue />
          <Button disabled={busy || !workspace.data}>{t("cfg.saveSources")}</Button>
        </ValidatedForm>
      </Disclosure>
      <Issue error={revokeError || workspace.error} />
    </Panel>
  );
}
