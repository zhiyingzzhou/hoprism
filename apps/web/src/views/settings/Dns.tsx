import { useState } from "react";
import { Link } from "react-router-dom";
import { Field } from "@/components/panel/Field";
import { Panel } from "@/components/panel/Panel";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";
import { anchor } from "./catalog";
import { useSettingFocus } from "./useSettingFocus";

type TranslateFn = ReturnType<typeof useI18n>["t"];

function rcodeDescription(status: number, t: TranslateFn): string {
  switch (status) {
    case 0:
      return t("cfg.dnsRcode0");
    case 1:
      return t("cfg.dnsRcode1");
    case 2:
      return t("cfg.dnsRcode2");
    case 3:
      return t("cfg.dnsRcode3");
    case 4:
      return t("cfg.dnsRcode4");
    case 5:
      return t("cfg.dnsRcode5");
    default:
      return t("cfg.dnsRcodeOther", { status });
  }
}

function summarizeDnsResponse(data: unknown, t: TranslateFn): string {
  if (!data || typeof data !== "object") return "";
  const record = data as { Status?: unknown; Answer?: unknown };
  const parts: string[] = [];
  if (typeof record.Status === "number") {
    const label = rcodeDescription(record.Status, t);
    parts.push(t("cfg.dnsStatusSummary", { status: record.Status, label }));
  }
  const answers = Array.isArray(record.Answer) ? record.Answer.length : 0;
  parts.push(answers > 0 ? t("cfg.dnsAnswerCount", { count: answers }) : t("cfg.dnsNoAnswers"));
  return parts.join(" · ");
}

export default function Dns() {
  const { t } = useI18n();
  const { backend } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    action = useAction(),
    [host, setHost] = useState(""),
    [recordType, setRecordType] = useState("A"),
    [answer, setAnswer] = useState(""),
    [summary, setSummary] = useState("");
  useSettingFocus();
  if (backend.kind === "dae")
    return (
      <Panel title={t("cfg.openDaeNativeTools")}>
        <Button asChild>
          <Link id={anchor("dns")} to="/logs?tab=dns">
            {t("cfg.goToDnsDiag")}
          </Link>
        </Button>
      </Panel>
    );
  function flush(command: "flushDNS" | "flushFakeIP", label: string) {
    action.mutate({
      run: () => core(backend, command),
      keys: [],
      success: t("cfg.executedAction", { label }),
    });
  }
  return (
    <Panel title={t("cfg.tabDns")}>
      <ValidatedForm
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          setAnswer("");
          setSummary("");
          action.mutate({
            run: async () => {
              const reply = await core(backend, "dns", {
                query: { name: host.trim(), type: recordType },
              });
              setSummary(summarizeDnsResponse(reply, t));
              setAnswer(JSON.stringify(reply, null, 2));
            },
            keys: [],
          });
        }}
      >
        <p id="dns-query-path" className="text-xs leading-relaxed text-muted-foreground">
          {backend.kind === "mihomo" || backend.kind === "smart"
            ? t("cfg.dnsPathMihomo")
            : t("cfg.dnsPathOther")}
        </p>
        <div className="form-grid">
          <Field label={t("cfg.dnsDomain")} required layout="stacked">
            <Input
              id={anchor("dns")}
              value={host}
              required
              onChange={(event) => setHost(event.target.value)}
              placeholder="example.com"
            />
          </Field>
          <Field label={t("cfg.dnsRecordType")} layout="stacked">
            <Choice
              size="default"
              value={recordType}
              onValueChange={(choice) => setRecordType(choice)}
              aria-label={t("cfg.dnsRecordType")}
              options={["A", "AAAA", "CNAME", "MX", "TXT", "HTTPS"]}
            />
          </Field>
        </div>
        <div className="tools flush">
          <Button type="submit" disabled={action.isPending} aria-describedby="dns-query-path">
            {t("cfg.dnsQuery")}
          </Button>
          {canOp && (
            <>
              <Button
                variant="outline"
                type="button"
                disabled={action.isPending}
                onClick={() => flush("flushDNS", t("cfg.flushDnsCacheFull"))}
              >
                {t("cfg.flushDnsCache")}
              </Button>
              <Button
                variant="outline"
                type="button"
                disabled={action.isPending}
                onClick={() => flush("flushFakeIP", t("cfg.flushFakeIpCacheFull"))}
              >
                {t("cfg.flushFakeIpCache")}
              </Button>
            </>
          )}
        </div>
        {answer && (
          <figure>
            <figcaption className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <span>{t("cfg.dnsResultTitle")}</span>
              {summary && <span className="text-xs font-medium text-foreground">{summary}</span>}
            </figcaption>
            <pre className="code-block">{answer}</pre>
          </figure>
        )}
      </ValidatedForm>
    </Panel>
  );
}
