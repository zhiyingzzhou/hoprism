import { useState } from "react";
import { Disclosure } from "@/components/Disclosure";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { Textarea } from "@/components/ui/Textarea";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { asBool, asDoc, asDocList, asStr, asStrList } from "./doc-helpers";
import {
  allowed,
  DaeResult,
  formValues,
  type NativeDoc,
  type Resources,
  useDaeJob,
} from "./useDaeJob";

export function GroupActions({ group, caps }: { group: NativeDoc; caps: Resources }) {
  const { t } = useI18n();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const job = useDaeJob();
  const [error, setError] = useState("");
  const [field, setField] = useState("");
  const groupId = asStr(group.id);
  const groupCaps = asDoc(group.capabilities);
  const fields = asStrList(groupCaps?.mutable_config);
  const active = fields.includes(field) ? field : (fields[0] ?? "");
  const members = asDocList(group.members);
  const selectedMember = asStr(asDoc(asDoc(asDoc(group.runtime)?.selection)?.tcp)?.member_id);
  const configRevision = asStr(group.config_revision);
  const groupConfig = asDoc(group.config);

  return (
    <>
      {canOp &&
        asBool(groupCaps?.can_select) &&
        allowed(caps, "groups", "selection") &&
        members.length > 0 && (
          <ValidatedForm
            className="form-stack"
            onSubmit={(event) => {
              const form = formValues(event);
              job.mutate({
                op: "select",
                name: groupId,
                body: { member_id: form.member, network: form.network },
              });
            }}
          >
            <Field label={t("dae.groupMember")} layout="stacked">
              <Choice
                size="default"
                name="member"
                key={selectedMember}
                defaultValue={selectedMember}
                aria-label={t("dae.groupMember")}
                options={members.map((member) => ({
                  value: asStr(member.id),
                  label: asStr(member.name),
                }))}
              />
            </Field>
            <Field label={t("dae.applyProtocol")} layout="stacked">
              <Choice
                size="default"
                name="network"
                aria-label={t("dae.applyProtocol")}
                options={[{ value: "both", label: "TCP + UDP" }, "tcp", "udp"]}
              />
            </Field>
            <Button disabled={job.isPending}>{t("dae.selectMember")}</Button>
          </ValidatedForm>
        )}
      {canOp && fields.length > 0 && allowed(caps, "groups", "config_patch") && (
        <Disclosure title={t("dae.editGroupParams", { revision: configRevision })}>
          <ValidatedForm
            className="form-stack"
            onSubmit={(event) => {
              const form = formValues(event);
              let value: unknown;
              setError("");
              try {
                value = JSON.parse(form.value ?? "");
              } catch {
                setError(t("dae.invalidJsonValue"));
                return;
              }
              job.mutate({
                op: "patchGroup",
                name: groupId,
                revision: configRevision,
                body: {
                  operations: [
                    {
                      op: "replace",
                      path: active === "policy" ? "/policy" : `/config/${active}`,
                      value,
                    },
                  ],
                },
              });
            }}
          >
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
              label={t("dae.jsonFieldValue")}
              required
              layout="stacked"
              error={error || undefined}
            >
              <Textarea
                key={`${active}:${configRevision}`}
                name="value"
                required
                defaultValue={JSON.stringify(
                  active === "policy" ? group.policy : (groupConfig?.[active] ?? null),
                )}
                onChange={() => setError("")}
              />
            </Field>
            <Button disabled={job.isPending}>{t("dae.saveAtRevision")}</Button>
          </ValidatedForm>
        </Disclosure>
      )}
      <Issue error={job.error} />
      <DaeResult value={job.data} />
    </>
  );
}
