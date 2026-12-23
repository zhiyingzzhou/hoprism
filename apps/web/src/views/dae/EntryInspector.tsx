import { useQuery } from "@tanstack/react-query";
import { useConfirmation } from "@/components/Confirmation";
import { Disclosure } from "@/components/Disclosure";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { RecordJson } from "@/components/panel/RecordJson";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { DialogDescription, DialogFrame, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { sourceQueryKey } from "@/lib/backend-sources";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";
import { asDoc, asStr, asStrList, decodeDaeObject } from "./doc-helpers";
import { GroupActions } from "./GroupActions";
import {
  allowed,
  type DaeOp,
  DaeResult,
  formValues,
  type Job,
  type NativeDoc,
  type Resources,
  useDaeJob,
} from "./useDaeJob";

export function EntryInspector({
  op,
  row,
  caps,
  dismiss,
}: {
  op: DaeOp;
  row: NativeDoc;
  caps: Resources;
  dismiss: () => void;
}) {
  const { t } = useI18n();
  const ask = useConfirmation();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const job = useDaeJob();
  const detailOp = (
    {
      groups: "group",
      nodes: "node",
      providers: "provider",
      flows: "flow",
    } as Partial<Record<DaeOp, Job["op"]>>
  )[op];
  const rowId = asStr(row.id);
  const rowTargetId = asStr(row.entry_id) || rowId;
  const detail = useQuery({
    queryKey: sourceQueryKey("core", backend, detailOp, rowId),
    queryFn: async ({ signal }) => {
      if (!detailOp) throw Error("Unsupported detail operation");
      return decodeDaeObject(await core<unknown>(backend, detailOp, { name: rowId }, signal), t);
    },
    enabled: !!detailOp,
  });
  const entry = detail.data || row;
  const remove = canOp
    ? (
        {
          providers: allowed(caps, "providers", "can_manage") && "deleteProvider",
          nodes: allowed(caps, "nodes", "can_manage") && "deleteNode",
          dnsCache: allowed(caps, "dns_cache", "delete_entry") && "deleteDNS",
          connections: allowed(caps, "connections", "can_close") && "close",
        } as Record<string, Job["op"] | false>
      )[op]
    : false;
  const target = op === "groups" ? "group" : op === "nodes" ? "node" : "";
  const probe = asDoc(caps.probes);
  const probeTargets = asStrList(probe?.targets);
  const probeKinds = asStrList(probe?.kinds);
  const probeTransports = asStrList(probe?.transports);
  const probeIpVersions = asStrList(probe?.ip_versions);
  const entryCaps = asDoc(entry.capabilities);
  const transport =
    target === "group"
      ? asStrList(entryCaps?.probe_transports).filter((value) => probeTransports.includes(value))
      : probeTransports;

  return (
    <DialogFrame open onClose={dismiss} sheet={false} showCloseButton>
      <DialogHeader>
        <DialogTitle>
          {asStr(entry.name) ||
            asStr(entry.domain) ||
            asStr(entry.expression) ||
            t("dae.recordDetailTitle")}
        </DialogTitle>
        <DialogDescription>
          {asStr(entry.id) ||
            asStr(entry.entry_id) ||
            asStr(entry.rule_id) ||
            t("dae.backendReportedData")}
        </DialogDescription>
      </DialogHeader>
      <Issue error={detail.error || job.error} />
      {op === "groups" && detail.data && <GroupActions group={detail.data} caps={caps} />}
      {canOp &&
        target &&
        probe &&
        allowed(caps, "probes") &&
        probeTargets.includes(target) &&
        !!probeKinds.length &&
        !!transport.length &&
        !!probeIpVersions.length && (
          <Disclosure
            title={target === "node" ? t("dae.probeNodeTitle") : t("dae.probeGroupTitle")}
          >
            <ValidatedForm
              className="form-stack"
              onSubmit={(event) => {
                const form = formValues(event);
                job.mutate({
                  op: "probe",
                  body: {
                    target:
                      target === "group"
                        ? { type: target, group_id: rowId }
                        : { type: target, node_id: rowId },
                    kind: form.kind,
                    transport: [form.network],
                    ip_version: form.ip,
                    warmth: form.warmth,
                    ...(target === "group" ? { members: "direct" } : {}),
                  },
                });
              }}
            >
              <div className="form-grid">
                {(
                  [
                    ["kind", t("dae.probeKind"), probeKinds],
                    ["network", t("dae.probeNetwork"), transport],
                    ["ip", t("dae.probeIpVersion"), probeIpVersions],
                    ["warmth", t("dae.probeWarmth"), ["cold", "warm"]],
                  ] as [string, string, string[]][]
                ).map(([name, label, options]) => (
                  <Field key={name} label={label} layout="stacked">
                    <Choice
                      size="default"
                      name={name}
                      aria-label={label}
                      options={
                        name === "warmth"
                          ? options.map((value) => ({
                              value,
                              label: t(value === "cold" ? "dae.coldProbe" : "dae.warmProbe"),
                            }))
                          : options
                      }
                    />
                  </Field>
                ))}
              </div>
              <Button disabled={job.isPending}>{t("dae.startProbe")}</Button>
            </ValidatedForm>
          </Disclosure>
        )}
      <div className="tools flush">
        {canOp &&
          op === "providers" &&
          asStr(entry.kind) !== "inline" &&
          allowed(caps, "providers", "can_refresh") && (
            <Button
              variant="outline"
              disabled={job.isPending}
              onClick={() => job.mutate({ op: "refreshProvider", name: rowId })}
            >
              {t("dae.updateProvider")}
            </Button>
          )}
        {remove && (
          <Button
            variant="outline"
            tone="destructive"
            disabled={job.isPending}
            onClick={async () => {
              if (
                await ask({
                  message:
                    op === "connections"
                      ? t("dae.closeConnectionConfirm")
                      : t("dae.deleteItemConfirm"),
                  tone: "destructive",
                })
              )
                job.mutate({ op: remove, name: rowTargetId }, { onSuccess: dismiss });
            }}
          >
            {op === "connections" ? t("dae.closeConnection") : t("dae.deleteItem")}
          </Button>
        )}
      </div>
      <DaeResult value={job.data} />
      <Disclosure title={t("dae.rawRecord")}>
        <RecordJson record={entry} label={t("dae.rawRecord")} />
      </Disclosure>
    </DialogFrame>
  );
}
