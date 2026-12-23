import { RotateCcw } from "lucide-react";
import { Suspense, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { FormDialogContent } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { useI18n } from "@/i18n";
import { ConfigEditor } from "@/views/ConfigEditor";
import { EditorSkeleton } from "../EditorSkeleton";
import defaultDnsConfig from "./dns-defaults.yaml?raw";
import {
  type DnsField,
  dnsSections,
  parseDnsFormValues,
  readDnsDocument,
  writeDnsFields,
} from "./dns-document";

function DnsInput({
  field,
  value,
  change,
  filterRules,
}: {
  field: DnsField;
  value: string;
  change: (text: string) => void;
  filterRules: boolean;
}) {
  const { t } = useI18n();
  const inherit = { value: "", label: t("cfg.followProfile") };
  const flagOptions = [
    inherit,
    { value: "true", label: t("cfg.enabled") },
    { value: "false", label: t("cfg.disabled") },
  ];
  const { kind, label, example } = field;
  const props = { "aria-label": label, value, spellCheck: false, autoComplete: "off", dir: "ltr" };
  const hint =
    filterRules && field.name === "fake-ip-filter" ? t("cfg.oneRulePerLine") : field.hint;
  const controlWidth = field.name === "fake-ip-range6" ? "w-48 max-w-[44vw]" : "w-36 max-w-[40vw]";
  if (kind === "map" || kind === "list")
    return (
      <Field label={label} layout="stacked" hint={hint} className="py-2">
        <Textarea
          {...props}
          placeholder={example}
          rows={2}
          onChange={(event) => change(event.target.value)}
        />
      </Field>
    );
  if (kind === "text")
    return (
      <Field label={label} hint={hint}>
        <Input
          {...props}
          className={controlWidth}
          placeholder={example}
          onChange={(event) => change(event.target.value)}
        />
      </Field>
    );
  if (kind === "flag" && value !== "")
    return (
      <Field label={label} hint={hint}>
        <Switch
          aria-label={label}
          checked={value === "true"}
          onCheckedChange={(checked) => change(String(checked))}
        />
      </Field>
    );
  const options =
    kind === "flag"
      ? flagOptions
      : !value
        ? [inherit, ...kind]
        : kind.includes(value)
          ? kind
          : [...kind, value];
  return (
    <Field label={label} hint={hint}>
      <Choice
        aria-label={label}
        size="default"
        className={controlWidth}
        value={value}
        options={options}
        onValueChange={change}
      />
    </Field>
  );
}

type Props = {
  initial: string;
  hasProfile: boolean;
  saving: boolean;
  stale: boolean;
  close: () => void;
  save: (content: string) => Promise<void>;
};

export default function DnsOverrideDialog({
  initial,
  hasProfile,
  saving,
  stale,
  close,
  save,
}: Props) {
  const { t } = useI18n();
  const initialContent = initial.trim() ? initial : defaultDnsConfig;
  const [initialVisual] = useState(() => parseDnsFormValues(initialContent));
  const [advanced, setAdvanced] = useState(() => Boolean(initialVisual.error));
  const [content, setContent] = useState(initialContent);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [error, setError] = useState<Error | null>(() => initialVisual.error);
  const visual = useMemo(
    () => (advanced ? { values: {}, error: null } : parseDnsFormValues(content)),
    [content, advanced],
  );
  const values = visual.values;
  const visibleError = error ?? visual.error;
  const filterRules = (edits["fake-ip-filter-mode"] ?? values["fake-ip-filter-mode"]) === "rule";
  const readOnly = stale || saving || !hasProfile;

  function changeMode() {
    try {
      if (advanced) {
        const parsed = parseDnsFormValues(content);
        if (parsed.error) throw parsed.error;
      } else setContent(writeDnsFields(content, edits));
      setEdits({});
      setError(null);
      setAdvanced(!advanced);
    } catch (problem) {
      setError(problem as Error);
    }
  }

  async function submit() {
    try {
      const next = advanced ? content : writeDnsFields(content, edits);
      readDnsDocument(next);
      if (next === initial) close();
      else await save(next);
    } catch (problem) {
      setError(problem as Error);
    }
  }

  return (
    <FormDialogContent
      title={t("cfg.labelDnsOverride")}
      titleActions={
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={readOnly}
            onClick={() => {
              setContent(defaultDnsConfig);
              setEdits({});
              setError(null);
            }}
          >
            <RotateCcw aria-hidden />
            {t("cfg.resetToDefaults")}
          </Button>
          <Button type="button" size="sm" disabled={saving} onClick={changeMode}>
            {advanced ? t("cfg.modeVisual") : t("cfg.modeAdvanced")}
          </Button>
        </>
      }
      cancelBtn={t("common.cancel")}
      okBtn={t("common.save")}
      loading={saving}
      okDisabled={readOnly}
      onCancel={close}
      onOk={() => void submit()}
    >
      <div className="stack">
        <Notice tone="info" role="note">
          {t("cfg.dnsProfileScope")}
        </Notice>
        <Notice tone="warning" role="note">
          {t("cfg.dnsOverrideWarning")}
        </Notice>
        {!hasProfile && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("cfg.dnsNoProfilePrefix")}
            <Link to="/profile" className="text-primary-text underline">
              {t("cfg.dnsNoProfileLink")}
            </Link>
            {t("cfg.dnsNoProfileSuffix")}
          </p>
        )}
        {stale && !visibleError && (
          <p role="status" className="text-xs leading-relaxed text-muted-foreground">
            {t("cfg.dnsStaleNotice")}
          </p>
        )}
        <Issue error={visibleError} />
        {advanced ? (
          <div className="relative h-[min(52dvh,28rem)] min-h-40 overflow-hidden rounded-xl border">
            <Suspense fallback={<EditorSkeleton label={t("cfg.loadingYamlEditor")} />}>
              <ConfigEditor
                title={t("cfg.dnsOverrideYaml")}
                value={content}
                readOnly={readOnly}
                onChange={(text) => {
                  setContent(text);
                  setError(null);
                }}
              />
            </Suspense>
          </div>
        ) : (
          <fieldset disabled={readOnly} className="grid min-w-0 gap-(--form-gap)">
            {dnsSections.map(({ label, fields }) => (
              <section key={label}>
                <h3 className="mb-2 text-sm font-semibold">{label}</h3>
                {fields.map((field) => (
                  <DnsInput
                    key={field.name}
                    field={field}
                    value={edits[field.name] ?? values[field.name] ?? ""}
                    filterRules={filterRules}
                    change={(text) => {
                      setError(null);
                      setEdits((current) => {
                        const next = { ...current, [field.name]: text };
                        if (text === values[field.name]) delete next[field.name];
                        return next;
                      });
                    }}
                  />
                ))}
              </section>
            ))}
          </fieldset>
        )}
      </div>
    </FormDialogContent>
  );
}
