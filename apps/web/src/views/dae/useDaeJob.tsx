import { useMutation } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { Disclosure } from "@/components/Disclosure";
import { RecordJson } from "@/components/panel/RecordJson";
import { useI18n } from "@/i18n";
import { type Models, qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";

import { type DaeOp, decodeDaeObject, type NativeDoc, type Resources } from "./doc-helpers";

export type { DaeOp, NativeDoc, Resources };

export type Job = Omit<Models["CoreRequest"], "op"> & { op: Exclude<DaeOp, "events" | "logs"> };

export const allowed = (caps: Resources, resource: string, flag?: string) =>
  caps[resource]?.available === true && (!flag || caps[resource]?.[flag] === true);

export function useDaeJob() {
  const { backend } = useApp();
  const { t } = useI18n();
  return useMutation({
    mutationFn: async ({ op, ...fields }: Job) =>
      decodeDaeObject(await core<unknown>(backend, op, fields), t),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: sourceQueryKey("core", backend) });
    },
  });
}

export function DaeResult({ value }: { value: NativeDoc | undefined }) {
  const { t } = useI18n();
  const opId =
    typeof value?.operation_id === "string" || typeof value?.operation_id === "number"
      ? String(value.operation_id)
      : "";
  const status = typeof value?.status === "string" ? value.status : "";
  return value ? (
    <Disclosure
      variant="inset"
      defaultOpen
      title={opId ? t("dae.jobTitle", { id: opId, status }) : t("dae.opResult")}
    >
      <RecordJson
        record={value.result ?? value}
        label={opId ? t("dae.jobTitle", { id: opId, status }) : t("dae.opResult")}
      />
    </Disclosure>
  ) : null;
}

export const formValues = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
};
