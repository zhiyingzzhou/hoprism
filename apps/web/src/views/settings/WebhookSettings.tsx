import { Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { ModalDialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { useApp } from "@/lib/queries/context";
import { saveWebhookSettings, testWebhook, useWebhookSettings } from "@/lib/queries/settings";
import { useViewSignal } from "@/lib/useRequestController";

type Template = Models["WebhookSettingsInput"]["template"];

export function WebhookSettings({ close }: { close: () => void }) {
  const { notice } = useApp();
  const viewSignal = useViewSignal();
  const { t } = useI18n();
  const query = useWebhookSettings();
  const [enabled, setEnabled] = useState<boolean>();
  const [template, setTemplate] = useState<Template>("generic");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [onRefreshError, setOnRefreshError] = useState(true);
  const [expireDays, setExpireDays] = useState("7");
  const [quotaPct, setQuotaPct] = useState("90");
  const formRef = useRef<HTMLFormElement>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [testError, setTestError] = useState<Error | null>(null);

  useEffect(() => {
    if (!query.data || enabled !== undefined) return;
    setEnabled(query.data.enabled);
    setTemplate(query.data.template);
    setOnRefreshError(query.data.onRefreshError);
    setExpireDays(String(query.data.expireWarningDays));
    setQuotaPct(String(query.data.quotaWarningPercent));
  }, [query.data, enabled]);

  const ready = query.data && enabled !== undefined;
  const busy = saving || testing;
  async function save() {
    if (!ready || busy) return;
    setSaving(true);
    setError(null);
    setTestError(null);
    try {
      await saveWebhookSettings(
        {
          enabled,
          template,
          url: url.trim() || undefined,
          secret: secret || undefined,
          clearSecret,
          onRefreshError,
          expireWarningDays: Number(expireDays),
          quotaWarningPercent: Number(quotaPct),
        },
        viewSignal(),
      );
      if (viewSignal().aborted) return;
      notice(t("webhook.savedNotice"));
      close();
    } catch (problem) {
      if (viewSignal().aborted) return;
      setError(problem as Error);
    } finally {
      setSaving(false);
    }
  }

  async function sendTest() {
    setTesting(true);
    setTestError(null);
    try {
      await testWebhook(viewSignal());
      if (viewSignal().aborted) return;
      notice(t("webhook.testSentNotice"));
    } catch (problem) {
      if (viewSignal().aborted) return;
      setTestError(problem as Error);
    } finally {
      setTesting(false);
    }
  }

  const urlRequired = enabled && !query.data?.hasUrl;

  return (
    <ModalDialog
      open
      title={t("webhook.title")}
      okBtn={t("common.save")}
      cancelBtn={t("common.cancel")}
      loading={saving}
      okDisabled={busy || !ready}
      onCancel={close}
      onClose={() => !saving && close()}
      onOk={() => formRef.current?.requestSubmit()}
      titleActions={
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !query.data?.hasUrl}
          onClick={() => void sendTest()}
        >
          <Send className="size-3.5" aria-hidden />
          {testing ? t("webhook.testing") : t("webhook.test")}
        </Button>
      }
    >
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">{t("webhook.description")}</p>

        <Issue error={testError || query.error} />

        {query.isLoading ? (
          <LoadingSkeleton kind="form" label={t("webhook.loading")}>
            <div className="space-y-3">
              <SkeletonBlock className="h-9 w-full" />
              <SkeletonBlock className="h-9 w-full" />
              <SkeletonBlock className="h-9 w-full" />
            </div>
          </LoadingSkeleton>
        ) : (
          !query.data && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t("cfg.reload")}
            </Button>
          )
        )}
        {ready && (
          <ValidatedForm
            ref={formRef}
            serverError={error}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="divide-y divide-border/60 [&>[data-slot=field]]:py-3">
              <Field label={t("webhook.enable")}>
                <Switch
                  aria-label={t("webhook.enable")}
                  checked={enabled}
                  onCheckedChange={(checked) => {
                    setEnabled(checked);
                    setError(null);
                  }}
                />
              </Field>
              <Field name="template" label={t("webhook.template")}>
                <Choice
                  size="default"
                  aria-label={t("webhook.template")}
                  value={template}
                  options={[
                    { value: "generic", label: t("webhook.templateGeneric") },
                    { value: "bark", label: "Bark" },
                    { value: "telegram", label: "Telegram" },
                    { value: "feishu", label: t("webhook.templateFeishu") },
                    { value: "discord", label: "Discord" },
                  ]}
                  onValueChange={(next) => {
                    setTemplate(next as Template);
                    setError(null);
                  }}
                />
              </Field>
              <Field
                name="url"
                label={t("webhook.urlLabel")}
                required={urlRequired}
                layout="stacked"
                hint={
                  query.data?.hasUrl
                    ? t("webhook.urlConfiguredHint", {
                        host: query.data.host || t("webhook.urlSavedFallback"),
                      })
                    : t("webhook.urlEmptyHint")
                }
              >
                <Input
                  type="url"
                  required={urlRequired}
                  placeholder="https://example.com/webhook"
                  value={url}
                  onChange={(event) => {
                    setUrl(event.target.value);
                    setError(null);
                  }}
                />
              </Field>
              <Field
                name="secret"
                label={t("webhook.secretLabel")}
                layout="stacked"
                hint={
                  query.data?.hasSecret && !clearSecret
                    ? t("webhook.secretConfiguredHint")
                    : t("webhook.secretEmptyHint")
                }
              >
                <div className="flex items-center gap-2">
                  <Input
                    type="password"
                    autoComplete="new-password"
                    placeholder={t("webhook.secretPlaceholder")}
                    value={secret}
                    onChange={(event) => {
                      setSecret(event.target.value);
                      setClearSecret(false);
                      setError(null);
                    }}
                  />
                  {query.data?.hasSecret && (
                    <Button
                      type="button"
                      size="sm"
                      variant={clearSecret ? "destructive" : "outline"}
                      onClick={() => {
                        setClearSecret(!clearSecret);
                        setSecret("");
                        setError(null);
                      }}
                    >
                      {clearSecret ? t("webhook.secretWillClear") : t("webhook.secretClear")}
                    </Button>
                  )}
                </div>
              </Field>
              <Field label={t("webhook.onRefreshError")}>
                <Switch
                  aria-label={t("webhook.onRefreshError")}
                  checked={onRefreshError}
                  onCheckedChange={setOnRefreshError}
                />
              </Field>
              <Field
                name="expireWarningDays"
                label={t("webhook.expireDaysLabel")}
                hint={t("webhook.expireDaysHint")}
              >
                <Input
                  type="number"
                  className="w-24"
                  required
                  min={0}
                  max={90}
                  step={1}
                  value={expireDays}
                  onChange={(event) => {
                    setExpireDays(event.target.value);
                    setError(null);
                  }}
                />
              </Field>
              <Field
                name="quotaWarningPercent"
                label={t("webhook.quotaPctLabel")}
                hint={t("webhook.quotaPctHint")}
              >
                <Input
                  type="number"
                  className="w-24"
                  required
                  min={0}
                  max={100}
                  step={1}
                  value={quotaPct}
                  onChange={(event) => {
                    setQuotaPct(event.target.value);
                    setError(null);
                  }}
                />
              </Field>
            </div>
            <FormIssue />
          </ValidatedForm>
        )}
      </div>
    </ModalDialog>
  );
}
