import type { FormEvent, ReactNode } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Disclosure } from "@/components/Disclosure";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { asDoc, asStrList } from "./doc-helpers";
import { DaeQueryFields } from "./QueryFields";
import { RuntimeSettingForm } from "./RuntimeSettingForm";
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

export function DaeActions({ op, caps, data }: { op: DaeOp; caps: Resources; data?: NativeDoc }) {
  const { t } = useI18n();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const ask = useConfirmation();
  const job = useDaeJob();
  const perform = async (
    command: Job["op"],
    label: string,
    fields: Omit<Job, "op"> = {},
    tone: "default" | "destructive" = "default",
  ) => {
    if (await ask({ message: t("dae.confirmPrompt", { action: label }), tone }))
      job.mutate({ op: command, ...fields });
  };
  const run = (event: FormEvent<HTMLFormElement>) => {
    const form = formValues(event);
    switch (op) {
      case "nodes":
        job.mutate({
          op: "createNode",
          body: { name: form.name, link: form.address },
        });
        break;
      case "providers":
        job.mutate({
          op: "createProvider",
          body: { name: form.name, kind: "subscription", url: form.address },
        });
        break;
      case "dns":
        job.mutate({
          op: "dns",
          body: {
            domain: form.host,
            type: [form.type],
            cache_mode: form.cache,
            ...(form.upstream ? { upstream: form.upstream } : {}),
          },
        });
        break;
      case "trace":
        job.mutate({
          op: "trace",
          body: {
            resolve: "none",
            input: {
              network: form.network,
              dst_port: Number(form.port),
              ...(form.domain ? { domain: form.domain } : {}),
              ...(form.dst ? { dst_ip: form.dst } : {}),
              ...(form.src ? { src_ip: form.src } : {}),
              ...(form.process ? { pname: form.process } : {}),
            },
          },
        });
        break;
      case "connections": {
        const query: Record<string, string> = {};
        if (form.network) query.type = form.network;
        if (form.src) query.src = form.src;
        if (!Object.keys(query).length) query.all = "true";
        void perform(
          "closeFiltered",
          query.all ? t("dae.closeAllConnections") : t("dae.closeMatchingConnections"),
          { query },
          "destructive",
        );
        break;
      }
      case "dnsCache": {
        const query: Record<string, string> = { name: form.name ?? "" };
        if (form.type) query.type = form.type;
        void perform(
          "deleteDNSName",
          t("dae.deleteDnsCacheFor", { name: form.name ?? "" }),
          { query },
          "destructive",
        );
        break;
      }
    }
  };

  if (op === "runtimeSettings" && data)
    return canOp ? <RuntimeSettingForm caps={caps} data={data} /> : null;

  let tools: ReactNode;
  if (op === "runtime" && canOp) {
    const commands: Array<readonly [Job["op"], string]> = (
      [
        ["reload", t("dae.cmd.reload")],
        ["suspend", t("dae.cmd.suspend")],
        ["resume", t("dae.cmd.resume")],
      ] as const
    ).filter(([command]) => allowed(caps, command));
    if (commands.length)
      tools = (
        <div className="tools flush">
          {commands.map(([command, label]) => (
            <Button
              key={command}
              size="sm"
              variant="outline"
              disabled={job.isPending}
              onClick={() => void perform(command, label)}
            >
              {label}
            </Button>
          ))}
        </div>
      );
  } else if (op === "geo" && canOp && allowed(caps, "geodata", "can_update")) {
    tools = (
      <div className="tools flush">
        <Button
          size="sm"
          variant="outline"
          disabled={job.isPending}
          onClick={() => void perform("updateGeo", t("dae.updateGeoConfirm"))}
        >
          {t("dae.updateGeo")}
        </Button>
      </div>
    );
  } else if ((op === "nodes" || op === "providers") && canOp && allowed(caps, op, "can_manage")) {
    tools = (
      <Disclosure title={op === "nodes" ? t("dae.addNode") : t("dae.addProvider")}>
        <ValidatedForm className="form-stack" onSubmit={run}>
          <Field label={t("dae.name")} required layout="stacked">
            <Input name="name" required maxLength={160} />
          </Field>
          <Field
            label={op === "nodes" ? t("dae.nodeLink") : t("dae.subscriptionUrl")}
            required
            layout="stacked"
          >
            <Input
              name="address"
              type={op === "nodes" ? "password" : "url"}
              required
              autoComplete="off"
            />
          </Field>
          <Button disabled={job.isPending}>{t("dae.submitCreate")}</Button>
        </ValidatedForm>
      </Disclosure>
    );
  } else if (op === "dns" || op === "trace") {
    tools = (
      <ValidatedForm className="form-stack" onSubmit={run}>
        <DaeQueryFields op={op} recordTypes={asStrList(asDoc(caps.dns_query)?.record_types)} />
        <Button disabled={job.isPending}>
          {op === "dns" ? t("dae.queryDns") : t("dae.simulateRuleMatch")}
        </Button>
      </ValidatedForm>
    );
  } else if (op === "connections" && canOp && allowed(caps, "connections", "can_close")) {
    tools = (
      <Disclosure title={t("dae.closeFilteredTitle")}>
        <ValidatedForm className="form-stack" onSubmit={run}>
          <div className="form-grid">
            <Field label={t("dae.protocol")} layout="stacked">
              <Choice
                size="default"
                name="network"
                aria-label={t("dae.protocol")}
                options={[{ value: "", label: t("dae.any") }, "tcp", "udp"]}
              />
            </Field>
            <Field label={t("dae.sourceAddress")} layout="stacked">
              <Input name="src" placeholder={t("dae.anySource")} />
            </Field>
          </div>
          <Button disabled={job.isPending} variant="outline">
            {t("dae.confirmCloseScope")}
          </Button>
        </ValidatedForm>
      </Disclosure>
    );
  } else if (op === "dnsCache" && canOp) {
    tools = (
      <div className="stack">
        {allowed(caps, "dns_cache", "flush") && (
          <Button
            size="sm"
            variant="outline"
            disabled={job.isPending}
            onClick={() => void perform("flushDNS", t("dae.flushDnsConfirm"), {}, "destructive")}
          >
            {t("dae.flushDns")}
          </Button>
        )}
        {allowed(caps, "dns_cache", "delete_name") && (
          <Disclosure title={t("dae.deleteDnsByDomain")}>
            <ValidatedForm className="form-stack" onSubmit={run}>
              <Field label={t("dae.cacheDomain")} required layout="stacked">
                <Input name="name" required />
              </Field>
              <Field label={t("dae.recordTypeOptional")} layout="stacked">
                <Input name="type" />
              </Field>
              <Button size="sm" disabled={job.isPending}>
                {t("dae.clearMatched")}
              </Button>
            </ValidatedForm>
          </Disclosure>
        )}
      </div>
    );
  }

  return tools ? (
    <>
      {tools}
      <Issue error={job.error} />
      {op === "nodes" && job.isSuccess && job.variables.op === "createNode" && (
        <Notice tone="success" role="status">
          {t("dae.nodeSavedNotice")}
        </Notice>
      )}
      <DaeResult value={job.data} />
    </>
  ) : null;
}
