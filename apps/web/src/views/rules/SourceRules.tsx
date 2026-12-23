import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { api, type Models, qc, value } from "@/lib/api";
import { sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";
import type { IndexedRule } from "./model";

export function useRuleSource(enabled: boolean) {
  const { backend } = useApp();
  return useQuery({
    queryKey: sourceQueryKey("core", backend, "rule-source"),
    enabled: enabled && backend.managed,
    queryFn: ({ signal }) =>
      value(api.GET("/backends/{backend}/rule-source", { ...sourceRequest(backend), signal })),
  });
}

export function sourceEntry(
  source: Models["RuleSource"] | undefined,
  rule: IndexedRule,
  count: number,
) {
  const original = source?.rules[rule.index];
  if (!source || !original || source.rules.length !== count) return;
  const parts = original.split(",").map((part) => part.trim());
  const firstPart = parts[0];
  if (
    !firstPart ||
    firstPart.replaceAll("-", "").toLowerCase() !== rule.type.toLowerCase() ||
    parts.at(-1) !== rule.proxy ||
    (parts.length === 3 ? parts[1] : "") !== (rule.payload ?? "")
  )
    return;
  return { original, index: rule.index, profile: source.profile, revision: source.revision };
}

export function RuleChangeDialog({
  change,
  removing,
  close,
}: {
  change: Models["SourceRuleChange"];
  removing: boolean;
  close: () => void;
}) {
  const { t } = useI18n();
  const { backend, notice } = useApp(),
    [draft, setDraft] = useState(change.original);
  const job = useMutation({
    mutationFn: () =>
      value(
        api.PATCH("/backends/{backend}/rule-source", {
          ...sourceRequest(backend),
          body: removing ? change : { ...change, replacement: draft.trim() },
        }),
      ),
    onSuccess: async () => {
      await Promise.all(
        ["core", "state", "profiles", "revisions"].map((key) =>
          qc.invalidateQueries({ queryKey: [key] }),
        ),
      );
      notice(t("rules.sourceSaved"));
      close();
    },
  });
  return (
    <DialogFrame
      open
      onClose={() => {
        if (!job.isPending) close();
      }}
      sheet
      showCloseButton={!job.isPending}
    >
      <DialogHeader>
        <DialogTitle>{removing ? t("rules.deleteRule") : t("rules.editRule")}</DialogTitle>
        <DialogDescription>
          {t("rules.editSourceDesc", { index: change.index + 1 })}
        </DialogDescription>
      </DialogHeader>
      <ValidatedForm
        className="flex min-h-0 flex-col gap-4"
        serverError={job.error}
        onSubmit={(event) => {
          event.preventDefault();
          if (!job.isPending && (removing || (draft.trim() && draft.trim() !== change.original)))
            job.mutate();
        }}
      >
        <DialogBody className="stack">
          {removing ? (
            <p className="surface-inset p-3 break-all">{change.original}</p>
          ) : (
            <Field name="rule" label={t("rules.ruleContent")} required layout="stacked">
              <Input
                autoFocus
                required
                value={draft}
                disabled={job.isPending}
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (job.error) job.reset();
                }}
                maxLength={8192}
              />
            </Field>
          )}
          <FormIssue />
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={job.isPending} onClick={close}>
            {t("rules.cancel")}
          </Button>
          <Button
            type="submit"
            variant={removing ? "destructive" : "default"}
            disabled={
              job.isPending || (!removing && (!draft.trim() || draft.trim() === change.original))
            }
          >
            {job.isPending
              ? t("rules.validating")
              : removing
                ? t("rules.confirmDelete")
                : t("rules.save")}
          </Button>
        </DialogFooter>
      </ValidatedForm>
    </DialogFrame>
  );
}
