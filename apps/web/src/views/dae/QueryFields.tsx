import type { ComponentProps } from "react";
import { useId } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { Field as FormField } from "@/components/panel/Field";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";

type QueryTextKey =
  | "dae.query.domain"
  | "dae.query.recordType"
  | "dae.query.cacheBehavior"
  | "dae.query.cacheNormal"
  | "dae.query.cacheBypass"
  | "dae.query.upstreamOptional"
  | "dae.query.dstDomain"
  | "dae.query.dstIp"
  | "dae.query.network"
  | "dae.query.dstPort"
  | "dae.query.srcIp"
  | "dae.query.processName";

type ChoiceOptionDef = string | { value: string; labelKey: QueryTextKey };
type Field = { name: string; labelKey: QueryTextKey } & (
  | { options: readonly ChoiceOptionDef[] }
  | {
      input?: Pick<
        ComponentProps<typeof Input>,
        "placeholder" | "required" | "type" | "min" | "max" | "defaultValue"
      >;
    }
);
const dns: Field[] = [
  {
    name: "host",
    labelKey: "dae.query.domain",
    input: { required: true, placeholder: "example.com" },
  },
  { name: "type", labelKey: "dae.query.recordType", options: ["A", "AAAA"] },
  {
    name: "cache",
    labelKey: "dae.query.cacheBehavior",
    options: [
      { value: "normal", labelKey: "dae.query.cacheNormal" },
      { value: "bypass", labelKey: "dae.query.cacheBypass" },
    ],
  },
  { name: "upstream", labelKey: "dae.query.upstreamOptional" },
];
const trace: Field[] = [
  { name: "domain", labelKey: "dae.query.dstDomain", input: { placeholder: "example.com" } },
  { name: "dst", labelKey: "dae.query.dstIp" },
  { name: "network", labelKey: "dae.query.network", options: ["tcp", "udp"] },
  {
    name: "port",
    labelKey: "dae.query.dstPort",
    input: { type: "number", min: 1, max: 65535, defaultValue: "443", required: true },
  },
  { name: "src", labelKey: "dae.query.srcIp" },
  { name: "process", labelKey: "dae.query.processName" },
];

export function DaeQueryFields({
  op,
  recordTypes,
  pending = false,
}: {
  op: "dns" | "trace";
  recordTypes?: string[];
  pending?: boolean;
}) {
  const { t } = useI18n();
  const baseId = useId();
  function control(field: Field, controlId: string, label: string) {
    if (pending) return <SkeletonBlock shape="rect" className="h-10 w-full" />;
    if ("options" in field) {
      const options: ComponentProps<typeof Choice>["options"] =
        field.name === "type" && recordTypes?.length
          ? recordTypes
          : field.options.map((opt) =>
              typeof opt === "string" ? opt : { value: opt.value, label: t(opt.labelKey) },
            );
      return (
        <Choice
          size="default"
          id={controlId}
          name={field.name}
          aria-label={label}
          options={options}
        />
      );
    }
    return <Input id={controlId} name={field.name} {...field.input} />;
  }
  return (
    <div className="form-grid" aria-hidden={pending || undefined}>
      {(op === "dns" ? dns : trace).map((field) => {
        const controlId = `${baseId}-${field.name}`;
        const label = t(field.labelKey);
        return (
          <FormField
            key={field.name}
            label={label}
            staticLabel={pending}
            required={!pending && "input" in field && field.input?.required}
            htmlFor={pending ? undefined : controlId}
            layout="stacked"
          >
            {control(field, controlId, label)}
          </FormField>
        );
      })}
    </div>
  );
}
