import { useId, useState } from "react";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { asDoc, asNum, asStr, asStrList } from "./doc-helpers";
import {
  allowed,
  DaeResult,
  formValues,
  type NativeDoc,
  type Resources,
  useDaeJob,
} from "./useDaeJob";

export function RuntimeSettingForm({ caps, data }: { caps: Resources; data: NativeDoc }) {
  const { t } = useI18n();
  const job = useDaeJob();
  const [field, setField] = useState("");
  const [error, setError] = useState("");
  const valueId = useId();
  const fields = asStrList(asDoc(caps.runtime_settings)?.fields).filter(
    (name) => name !== "geodata" || allowed(caps, "geodata", "configurable_sources"),
  );
  const active = fields.includes(field) ? field : fields[0];
  if (!active) return null;
  const [area = active, sub] = active.split(".");
  const current = active.startsWith("record_")
    ? asDoc(asDoc(data.recording)?.[active.slice(7)])?.mode
    : sub
      ? asDoc(data[area])?.[sub]
      : data[area];
  const key = `${active}:${JSON.stringify(current)}`;
  const logLevels = asStrList(asDoc(caps.logs)?.levels);

  return (
    <ValidatedForm
      className="stack"
      onSubmit={(event) => {
        const form = formValues(event);
        const rawValue = form.value ?? "";
        setError("");
        let value: unknown = rawValue;
        try {
          if (active === "geodata") value = JSON.parse(rawValue);
          else if (
            sub &&
            ["buffered_records", "max_records", "max_flows", "retention_seconds"].includes(sub)
          ) {
            value = Number(rawValue);
            if (!Number.isSafeInteger(value) || Number(value) < 0) throw Error();
          }
        } catch {
          setError(t("dae.invalidRuntimeValue"));
          return;
        }
        job.mutate({
          op: "patchRuntime",
          body: sub ? { [area]: { [sub]: value } } : { [active]: value },
        });
      }}
    >
      <p>{t("dae.paramSource", { source: asStr(data.source) || t("dae.notReported") })}</p>
      <div className="form-grid">
        <Field label={t("dae.mutableField")} layout="stacked">
          <Choice
            size="default"
            value={active}
            onValueChange={(choice) => {
              setField(choice);
              setError("");
            }}
            aria-label={t("dae.mutableField")}
            options={fields}
          />
        </Field>
        <Field
          label={t("dae.newValue")}
          required
          layout="stacked"
          htmlFor={valueId}
          error={error || undefined}
        >
          {active.startsWith("record_") || active === "log.level" ? (
            <Choice
              size="default"
              id={valueId}
              name="value"
              key={key}
              defaultValue={asStr(current)}
              aria-label={t("dae.newValue")}
              options={
                active.startsWith("record_")
                  ? ["on", "off", "auto"]
                  : logLevels.length
                    ? logLevels
                    : ["error", "warn", "info", "debug"]
              }
            />
          ) : active === "geodata" ? (
            <Textarea
              id={valueId}
              key={key}
              name="value"
              required
              rows={5}
              defaultValue={JSON.stringify(
                Object.fromEntries(
                  Object.entries(asDoc(current) || {}).filter(([k]) => k !== "source"),
                ),
                null,
                2,
              )}
              onChange={() => setError("")}
            />
          ) : (
            <Input
              id={valueId}
              name="value"
              key={key}
              required
              type="number"
              min={0}
              defaultValue={asNum(current) ?? 0}
              onChange={() => setError("")}
            />
          )}
        </Field>
      </div>
      <Button disabled={job.isPending}>{t("dae.saveRuntimeParams")}</Button>
      <Issue error={job.error} />
      <DaeResult value={job.data} />
    </ValidatedForm>
  );
}
