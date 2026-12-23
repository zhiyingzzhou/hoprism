import { Pencil, Tag } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { RecordJson } from "@/components/panel/RecordJson";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";
import { updatePreferences } from "@/lib/queries/settings";
import { ConnectionDetailBody, type ConnectionDetails } from "./ConnectionDetailFrame";

function SourceLabel({ address, current }: { address: string; current: string }) {
  const { t } = useI18n();
  const { backend } = useApp();
  const save = useAction();
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const labelId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  useLayoutEffect(() => {
    if (!editing && restoreFocus.current) {
      trigger.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [editing]);

  if (draft === null) {
    return (
      <Button
        ref={trigger}
        type="button"
        className="inspector-tag-trigger"
        variant="plain"
        aria-label={current ? t("conn.editSourceLabel") : t("conn.addSourceLabel")}
        aria-describedby={current ? labelId : undefined}
        onClick={() => setDraft(current)}
      >
        {current ? (
          <Pencil className="size-3 shrink-0" aria-hidden />
        ) : (
          <Tag className="size-3 shrink-0" aria-hidden />
        )}
        <span className="inspector-tag-value" id={labelId}>
          {current || t("conn.addLabel")}
        </span>
      </Button>
    );
  }
  function finish() {
    restoreFocus.current = true;
    setDraft(null);
  }
  const next = draft.trim();
  return (
    <ValidatedForm
      data-editing-draft
      className="inspector-tag-editor mt-2 gap-3"
      aria-label={t("conn.editSourceLabel")}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          if (!save.isPending) finish();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending || next === current) return;
        save.mutate(
          {
            run: () =>
              updatePreferences({
                sourceLabels: { [backend.id]: { [address]: next || null } },
              }),
            keys: [],
            success: next ? t("conn.sourceLabelSaved") : t("conn.sourceLabelRemoved"),
          },
          { onSuccess: finish },
        );
      }}
    >
      <Input
        autoFocus
        aria-label={t("conn.sourceLabel")}
        placeholder={t("conn.deviceName")}
        maxLength={64}
        value={draft}
        readOnly={save.isPending}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-(--field-gap)">
        <Button
          type="submit"
          size="sm"
          aria-label={t("conn.saveSourceLabel")}
          disabled={save.isPending || next === current}
        >
          {t("conn.save")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={t("conn.cancelSourceLabel")}
          disabled={save.isPending}
          onClick={finish}
        >
          {t("conn.cancel")}
        </Button>
      </div>
    </ValidatedForm>
  );
}

export default function ConnectionDetail({
  sample,
  format,
  live,
  onClose,
}: ConnectionDetails & { onClose: () => void }) {
  const { t } = useI18n();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const ask = useConfirmation();
  const action = useAction();
  const { record } = sample;
  const address = record.metadata.sourceIP;
  return (
    <ConnectionDetailBody
      sample={sample}
      format={format}
      sourceLabel={
        address && (
          <SourceLabel key={address} address={address} current={format.labels[address] ?? ""} />
        )
      }
      raw={<RecordJson record={record} label={t("conn.rawData")} live={live} />}
      actions={
        live &&
        canOp && (
          <>
            {backend.kind === "smart" && record.metadata.smartBlock === "normal" && (
              <Button
                variant="outline"
                size="sm"
                disabled={action.isPending}
                onClick={async () => {
                  if (await ask({ message: t("conn.smartDemoteConfirm"), tone: "destructive" })) {
                    action.mutate({
                      run: () => core(backend, "block", { name: record.id }),
                      keys: [],
                      success: t("conn.smartFeedbackAccepted"),
                    });
                  }
                }}
              >
                {t("conn.smartDemote")}
              </Button>
            )}
            <Button
              variant="destructive"
              size="sm"
              disabled={action.isPending}
              onClick={() =>
                action.mutate(
                  {
                    run: () => core(backend, "close", { name: record.id }),
                    keys: [],
                    success: t("conn.closeRequested"),
                  },
                  { onSuccess: onClose },
                )
              }
            >
              {t("conn.closeConnection")}
            </Button>
          </>
        )
      }
    />
  );
}
