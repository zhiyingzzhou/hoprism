import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Empty, Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { RecordJson } from "@/components/panel/RecordJson";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { sourceQueryKey } from "@/lib/backend-sources";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";
import { type NativeDoc, type Resources, useDaeJob } from "./Controls";
import { DaeEditorSkeleton } from "./DaeSkeletons";
import { asBool, asDoc, asDocList, asStr, asStrList, decodeDaeObject } from "./doc-helpers";

export default function SourceEditor({ snapshot, caps }: { snapshot: NativeDoc; caps: Resources }) {
  const { t } = useI18n();
  const ask = useConfirmation();
  const { backend } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    [selected, setSelected] = useState(""),
    [draft, setDraft] = useState<{
      id: string;
      revision: string;
      content: string;
    } | null>(null),
    [creating, setCreating] = useState(false),
    [path, setPath] = useState(""),
    [newContent, setNewContent] = useState(""),
    job = useDaeJob();
  const sources = asDocList(snapshot.sources),
    source = sources.find((entry) => asStr(entry.id) === selected) || sources[0],
    sourceId = asStr(source?.id),
    sourcePath = asStr(source?.path),
    validateCaps = asDoc(caps.config_validate),
    modes = asBool(validateCaps?.available) ? asStrList(validateCaps?.modes) : [],
    configCaps = asDoc(caps.config);
  const entry = useQuery({
      queryKey: sourceQueryKey("core", backend, "source", sourceId),
      queryFn: async ({ signal }) => {
        if (!sourceId) throw Error("Source missing");
        return decodeDaeObject(
          await core<unknown>(backend, "source", { name: sourceId }, signal),
          t,
        );
      },
      enabled: canOp && !!sourceId && !creating,
    }),
    doc = entry.data;
  const editingDraft = doc && draft?.id === sourceId ? draft : undefined,
    editing = Boolean(editingDraft),
    content = editingDraft ? editingDraft.content : asStr(doc?.content),
    version = editingDraft ? editingDraft.revision : asStr(doc?.content_sha256);
  const editable = canOp && asBool(configCaps?.writable) && asBool(source?.writable);
  return (
    <div className="form-stack">
      <p>
        {t("dae.configRevisionSummary", {
          revision: asStr(snapshot.revision) || "—",
          redaction: asBool(snapshot.secrets_redacted)
            ? t("dae.secretsRedacted")
            : t("dae.doNotExposeConfig"),
        })}
      </p>
      <div className="tools flush">
        {canOp && asBool(configCaps?.create) && asBool(configCaps?.writable) && (
          <Button size="sm" variant="outline" onClick={() => setCreating(!creating)}>
            {creating ? t("dae.backToSources") : t("dae.createSource")}
          </Button>
        )}
      </div>
      {creating ? (
        <ValidatedForm
          className="form-stack"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await ask(t("dae.createSourceConfirm")))
              job.mutate(
                { op: "createSource", body: { path, content: newContent } },
                {
                  onSuccess: () => {
                    setCreating(false);
                    setNewContent("");
                    setPath("");
                  },
                },
              );
          }}
        >
          <Field label={t("dae.relativePathLabel")} required layout="stacked">
            <Input required value={path} onChange={(event) => setPath(event.target.value)} />
          </Field>
          <Field label={t("dae.newConfigContent")} required layout="stacked">
            <Textarea
              rows={9}
              required
              value={newContent}
              onChange={(event) => setNewContent(event.target.value)}
            />
          </Field>
          <Button disabled={job.isPending}>{t("dae.createSourceBtn")}</Button>
        </ValidatedForm>
      ) : !source ? (
        <Empty>{t("dae.noConfigSources")}</Empty>
      ) : (
        <>
          <Field label={t("dae.configSource")} layout="stacked">
            <Choice
              size="default"
              value={sourceId}
              onValueChange={async (choice) => {
                if (
                  !editing ||
                  (await ask({ message: t("dae.discardUnsavedConfirm"), tone: "destructive" }))
                ) {
                  setSelected(choice);
                  setDraft(null);
                }
              }}
              aria-label={t("dae.configSource")}
              options={sources.map((item) => ({
                value: asStr(item.id),
                label: `${asStr(item.path)} · ${asStr(item.kind)}`,
              }))}
            />
          </Field>
          <Issue error={entry.error} />
          {entry.isLoading && <DaeEditorSkeleton label={t("dae.loadingSource")} />}
          {doc && (
            <>
              <Field
                label={editable ? t("dae.configContent") : t("dae.configContentReadonly")}
                layout="stacked"
              >
                <Textarea
                  aria-label={t("dae.configContent")}
                  rows={12}
                  className="code-input"
                  value={content}
                  readOnly={!editable}
                  onChange={(event) =>
                    setDraft({
                      id: sourceId,
                      revision: version,
                      content: event.target.value,
                    })
                  }
                />
              </Field>
              <div className="tools flush">
                {modes.map((mode) => (
                  <Button
                    variant="outline"
                    key={mode}
                    disabled={job.isPending}
                    onClick={() =>
                      job.mutate({
                        op: "validate",
                        body: {
                          mode,
                          sources: [{ id: sourceId, path: sourcePath, content }],
                        },
                      })
                    }
                  >
                    {mode === "full"
                      ? t("dae.validateFull")
                      : mode === "syntax"
                        ? t("dae.validateSyntax")
                        : mode}
                  </Button>
                ))}
                {editable && (
                  <Button
                    disabled={job.isPending || !editing}
                    onClick={async () => {
                      if (await ask(t("dae.saveSourceConfirm")))
                        job.mutate(
                          {
                            op: "saveSource",
                            name: sourceId,
                            revision: version,
                            body: { content },
                          },
                          { onSuccess: () => setDraft(null) },
                        );
                    }}
                  >
                    {t("dae.saveAtRevision")}
                  </Button>
                )}
                {editing && (
                  <Button
                    variant="ghost"
                    tone="destructive"
                    onClick={async () => {
                      if (
                        await ask({
                          message: t("dae.discardDraftConfirm"),
                          tone: "destructive",
                        })
                      ) {
                        setDraft(null);
                        void entry.refetch();
                      }
                    }}
                  >
                    {t("dae.discardDraft")}
                  </Button>
                )}
              </div>
            </>
          )}
        </>
      )}
      <Issue error={job.error} />
      {job.data && (
        <div>
          <RecordJson record={job.data} label={t("dae.configOpResult")} />
        </div>
      )}
    </div>
  );
}
