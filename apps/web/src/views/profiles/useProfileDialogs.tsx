import type { paths } from "@hoprism/contract";
import { lazy } from "react";
import { type TranslationKey, useI18n } from "@/i18n";
import { api, type Backend, value } from "@/lib/api";
import { sourceRequest } from "@/lib/backend-sources";
import type { Profile, Input as ProfileInput } from "@/lib/queries/profiles";
import type { ProfileDialogRequest } from "../ProfileDialog";
import {
  DocumentPreview,
  ProfileFormPreview,
  QrPreview,
  SequencePreview,
} from "../ProfileDialogSkeleton";
import type { EditorSpec } from "../ProfileDialogs";
import type { SectionSpec } from "../SequenceEditor";
import { newProfile, type ProfileDialogAction, sequenceSections } from "./profiles-state";

const ProfileForm = lazy(() => import("@/components/profiles/ProfileViewer"));
const ProfileEditor = lazy(() =>
  import("../ProfileDialogs").then((module) => ({
    default: module.ProfileEditor,
  })),
);
const SequenceEditor = lazy(() => import("../SequenceEditor"));

const actionTitleKeys: Record<ProfileDialogAction, TranslationKey> = {
  shareQr: "profileView.qrTitle",
  editInfo: "profileView.actionEditInfo",
  editFile: "profileView.actionEditFile",
  editRules: "profileView.actionEditRules",
  editProxies: "profileView.actionEditProxies",
  editGroups: "profileView.actionEditGroups",
  editOverride: "profileView.actionEditOverride",
  editScript: "profileView.actionEditScript",
};

export function useProfileDialogs({
  backend,
  changed,
  closeDialog,
  saved,
  setDialog,
  canOperate = true,
}: {
  backend: Backend;
  changed: () => Promise<void>;
  closeDialog: () => void;
  saved: (item?: Profile, message?: string) => Promise<void>;
  setDialog: (next: ProfileDialogRequest | null) => void;
  canOperate?: boolean;
}) {
  const { t } = useI18n();

  const read = (id: string, signal: AbortSignal) =>
    value(
      api.GET("/backends/{backend}/profiles/{id}", { ...sourceRequest(backend, { id }), signal }),
    );

  const update = (id: string, input: ProfileInput) =>
    value(
      api.PUT("/backends/{backend}/profiles/{id}", {
        ...sourceRequest(backend, { id }),
        body: input,
      }),
    );

  const documentView = (spec: EditorSpec) => (
    <ProfileEditor spec={spec} close={closeDialog} changed={changed} />
  );

  async function editDocument(
    key: Omit<paths["/backends/{backend}/documents/{kind}/{id}"]["parameters"]["path"], "backend">,
    title: string,
    signal: AbortSignal,
    options: Partial<Pick<EditorSpec, "stage" | "reset">> = {},
  ) {
    if (!canOperate) throw Error(t("profileView.documentReadMissing"));
    const scoped = sourceRequest(backend, key);
    const document = await value(
      api.GET("/backends/{backend}/documents/{kind}/{id}", { ...scoped, signal }),
    );
    if (typeof document?.text !== "string" || !document.revision)
      throw Error(t("profileView.documentReadMissing"));
    return documentView({
      title,
      initial: document.text,
      language: key.kind === "global" && key.id === "script" ? "js" : "yaml",
      ...options,
      save: canOperate
        ? async (text) => {
            await value(
              api.PUT("/backends/{backend}/documents/{kind}/{id}", {
                ...scoped,
                body: { text, revision: document.revision },
              }),
            );
          }
        : undefined,
    });
  }

  async function openEdit(item: Profile, action: ProfileDialogAction, signal: AbortSignal) {
    const title = t(actionTitleKeys[action]);
    if (action === "editFile") return editDocument({ kind: "profile", id: item.id }, title, signal);
    const input = await read(item.id, signal);
    if (action === "editInfo") {
      return <ProfileForm initial={input} id={item.id} saved={saved} close={closeDialog} />;
    }
    if (action === "shareQr") {
      let qrValue = "";
      try {
        const shareUrl = new URL(input.url);
        shareUrl.searchParams.set("name", item.name);
        qrValue = shareUrl.toString();
      } catch {
        qrValue = "";
      }
      return documentView({ title, initial: qrValue, qr: true });
    }
    const section = sequenceSections[action];
    if (section) {
      const { parse } = await import("yaml");
      let source: Record<string, unknown>;
      try {
        const parsed = parse(input.content);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error();
        source = parsed;
      } catch {
        source = {
          proxies: await value(
            api.POST("/node-links", { body: { content: input.content }, signal }),
          ),
        };
      }
      const spec: SectionSpec = {
        title,
        section,
        source,
        ruleHints:
          section !== "proxies"
            ? await value(
                api.GET("/backends/{backend}/profiles/{id}/rule-hints", {
                  ...sourceRequest(backend, { id: item.id }),
                  signal,
                }),
              )
            : { groups: [], ruleSets: [], subRules: [], proxyProviders: [] },
        nodes: item.nodes,
        sequence: input.sequences?.[section],
        save: async (sequence) => {
          await update(item.id, {
            ...input,
            sequences: { ...input.sequences, [section]: sequence },
          });
          await changed();
        },
      };
      return <SequenceEditor spec={spec} close={closeDialog} />;
    }
    const key =
      action === "editScript" ? "script" : action === "editOverride" ? "override" : "content";
    return documentView({
      title,
      initial:
        input[key] ||
        (key === "script" ? "function main(config, profileName) {\n  return config;\n}\n" : "{}\n"),
      language: key === "script" ? "js" : "yaml",
      stage: key === "script" ? "profileScript" : key === "override" ? "profileMerge" : undefined,
      save: async (text) => {
        await update(item.id, { ...input, [key]: text });
      },
    });
  }

  const globalEditor = (id: "merge" | "script") => {
    const title =
      id === "merge" ? t("profileView.globalMergeTitle") : t("profileView.globalScriptTitle");
    const stage = id === "merge" ? "globalMerge" : "globalScript";
    setDialog({
      layout: "document",
      title,
      preview: (state) => <DocumentPreview {...state} stage={stage} reset={id === "script"} />,
      load: (signal) =>
        editDocument({ kind: "global", id }, title, signal, {
          stage,
          reset:
            id === "script"
              ? "// Define main function (script entry)\n\nfunction main(config, profileName) {\n  return config;\n}\n"
              : undefined,
        }),
    });
  };

  const openItemDialog = (item: Profile, action: ProfileDialogAction) =>
    setDialog({
      layout:
        action === "editInfo"
          ? "form"
          : action === "shareQr"
            ? "qr"
            : Object.hasOwn(sequenceSections, action)
              ? "sequence"
              : "document",
      title: t(actionTitleKeys[action]),
      preview: (state) => {
        if (action === "editInfo")
          return (
            <ProfileFormPreview
              {...state}
              title={t("profileView.editProfileTitle")}
              label={t("profileView.loadingEditInfo")}
              remote={item.remote}
            />
          );
        if (action === "shareQr") return <QrPreview {...state} title={t("profileView.qrTitle")} />;
        const section = sequenceSections[action];
        if (section) return <SequencePreview {...state} section={section} />;
        return (
          <DocumentPreview
            {...state}
            stage={
              action === "editScript"
                ? "profileScript"
                : action === "editOverride"
                  ? "profileMerge"
                  : undefined
            }
          />
        );
      },
      load: (signal) => openEdit(item, action, signal),
    });

  const openCreateDialog = () =>
    setDialog({
      layout: "form",
      title: t("profileView.createProfileTitle"),
      preview: (state) => <ProfileFormPreview {...state} />,
      content: <ProfileForm initial={newProfile()} saved={saved} close={closeDialog} />,
    });

  return { globalEditor, openItemDialog, openCreateDialog };
}
