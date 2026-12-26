import { SearchCheck } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Field } from "@/components/panel/Field";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { FormDialogContent } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { useI18n } from "@/i18n";
import { useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";
import { useMountedRef, useRequestController } from "@/lib/useRequestController";
import { evaluateRules, type MatchQuery } from "./matcher";
import type { IndexedRule } from "./model";

export default function RuleTesterDialog({
  rules,
  close,
}: {
  rules: IndexedRule[];
  close: () => void;
}) {
  const { backend } = useApp();
  const { t } = useI18n();
  const [domain, setDomain] = useState("");
  const [ip, setIP] = useState("");
  const [dstPort, setDstPort] = useState("443");
  const [srcIP, setSrcIP] = useState("");
  const [process, setProcess] = useState("");
  const [network, setNetwork] = useState<"tcp" | "udp" | "">("tcp");
  const [dnsLoading, setDnsLoading] = useState(false);
  const [dnsNote, setDnsNote] = useState("");

  const trimmedPort = dstPort.trim();
  const portInvalid =
    trimmedPort !== "" &&
    (!/^\d+$/.test(trimmedPort) || Number(trimmedPort) < 1 || Number(trimmedPort) > 65535);

  const query: MatchQuery = useMemo(
    () => ({
      domain: domain.trim() || undefined,
      ip: ip.trim() || undefined,
      srcIP: srcIP.trim() || undefined,
      dstPort: trimmedPort && !portInvalid ? Number(trimmedPort) : undefined,
      process: process.trim() || undefined,
      network,
    }),
    [domain, ip, srcIP, trimmedPort, portInvalid, process, network],
  );

  const [settledQuery, setSettledQuery] = useState(query);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettledQuery(query), 150);
    return () => window.clearTimeout(timer);
  }, [query]);
  const mounted = useMountedRef();
  const dns = useRequestController(backend.sourceVersion);
  const matcherRules = useMemo(
    () =>
      rules.map((r) => ({
        type: r.type,
        payload: r.payload ?? "",
        proxy: r.proxy,
        disabled: r.disabled || r.extra?.disabled,
      })),
    [rules],
  );
  const result = useMemo(
    () => evaluateRules(matcherRules, settledQuery, { backendKind: backend.kind }),
    [matcherRules, settledQuery, backend.kind],
  );

  async function resolveDns() {
    const name = domain.trim();
    if (!name || dnsLoading) return;
    const signal = dns.begin();
    setDnsLoading(true);
    setDnsNote("");
    try {
      const resp = await core<{ Answer?: { type?: number; data?: string }[] }>(
        backend,
        "dns",
        {
          query: { name, type: "A" },
        },
        signal,
      );
      if (signal.aborted) return;
      const firstA = resp.Answer?.find((ans) => ans.data && /^\d+\.\d+\.\d+\.\d+$/.test(ans.data));
      if (firstA?.data) {
        setIP(firstA.data);
        setDnsNote(t("ruleTester.dnsResult", { ip: firstA.data }));
      } else {
        setDnsNote(t("ruleTester.dnsEmpty"));
      }
    } catch (problem) {
      if (!signal.aborted) setDnsNote((problem as Error).message);
    } finally {
      if (mounted.current) setDnsLoading(false);
    }
  }

  return (
    <FormDialogContent
      title={t("ruleTester.title")}
      disableOk
      cancelBtn={t("common.close")}
      onCancel={close}
    >
      <div className="space-y-4">
        <Notice tone="neutral" role="note">
          {t("ruleTester.notice", { count: rules.length })}
        </Notice>

        <div className="form-grid">
          <Field label={t("ruleTester.domain")} layout="stacked" className="col-span-full">
            <div className="flex items-center gap-2">
              <Input
                placeholder={t("ruleTester.domainPlaceholder")}
                value={domain}
                onChange={(event) => {
                  dns.cancel();
                  setDnsLoading(false);
                  setDnsNote("");
                  setDomain(event.target.value);
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={!domain.trim() || dnsLoading}
                onClick={() => void resolveDns()}
              >
                {dnsLoading ? t("ruleTester.resolvingDns") : t("ruleTester.resolveDns")}
              </Button>
            </div>
          </Field>
          <Field label={t("ruleTester.dstIp")} layout="stacked">
            <Input
              placeholder={t("ruleTester.dstIpPlaceholder")}
              value={ip}
              onChange={(event) => {
                dns.cancel();
                setDnsLoading(false);
                setDnsNote("");
                setIP(event.target.value);
              }}
            />
          </Field>
          <Field
            label={t("ruleTester.dstPort")}
            layout="stacked"
            error={portInvalid ? t("ruleTester.dstPortError") : undefined}
          >
            <Input
              type="number"
              min={1}
              max={65535}
              step={1}
              value={dstPort}
              onChange={(event) => setDstPort(event.target.value)}
            />
          </Field>
          <Field label={t("ruleTester.srcIp")} layout="stacked">
            <Input
              placeholder={t("ruleTester.srcIpPlaceholder")}
              value={srcIP}
              onChange={(event) => setSrcIP(event.target.value)}
            />
          </Field>
          <Field label={t("ruleTester.process")} layout="stacked">
            <Input
              placeholder={t("ruleTester.processPlaceholder")}
              value={process}
              onChange={(event) => setProcess(event.target.value)}
            />
          </Field>
          <Field label={t("ruleTester.protocol")} layout="stacked" className="col-span-full">
            <Choice
              size="default"
              className="w-full"
              aria-label={t("ruleTester.protocol")}
              value={network}
              options={[
                { value: "tcp", label: "TCP" },
                { value: "udp", label: "UDP" },
                { value: "", label: t("ruleTester.protocolUnspecified") },
              ]}
              onValueChange={(next) => setNetwork(next as "tcp" | "udp" | "")}
            />
          </Field>
        </div>

        {dnsNote && <p className="text-xs text-muted-foreground">{dnsNote}</p>}

        <div className="surface-inset space-y-2 p-3.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <SearchCheck className="size-4 text-primary-text" aria-hidden />
            {t("ruleTester.resultTitle")}
          </div>
          {result.matchedRule ? (
            <div className="space-y-1.5 text-sm">
              <div className="flex flex-wrap items-center gap-1.5">
                <Tag tone="muted">#{result.matchedIndex + 1}</Tag>
                <Tag tone="primary">{result.matchedRule.type}</Tag>
                <span className="font-mono text-xs break-all text-foreground">
                  {result.matchedRule.payload || "*"}
                </span>
                <span className="text-muted-foreground">→</span>
                <Tag tone="success">{result.matchedRule.proxy}</Tag>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{t("ruleTester.noMatch")}</p>
          )}
          {result.skippedExternalRules > 0 && (
            <p className="text-xs text-warning-foreground">
              {t("ruleTester.skippedExternal", { count: result.skippedExternalRules })}
            </p>
          )}
          {result.skippedUnsupportedRules > 0 && (
            <p className="text-xs text-warning-foreground">
              {t("ruleTester.skippedUnsupported", { count: result.skippedUnsupportedRules })}
            </p>
          )}
        </div>
      </div>
    </FormDialogContent>
  );
}
