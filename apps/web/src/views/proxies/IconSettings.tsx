import { Trash2 } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button, IconBtn } from "@/components/ui/Button";
import { Combobox } from "@/components/ui/Combobox";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { useApp } from "@/lib/queries/context";
import { updatePreferences } from "@/lib/queries/settings";
import { groupIcons, isStoredIcon, remoteIconURL } from "./group-icons";
import { IconSettingsActions, IconSettingsBody } from "./IconSettingsFrame";

const maxIconBytes = 32 * 1024;
const imageTypes = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"];
const inlineImage = /^(?:<svg\b|data:image\/)/i;

function pastedImage(
  source: string,
  fileHint: string,
  pastedFilename: (extension: string) => string,
) {
  if (source.length > maxIconBytes * 4) throw Error(fileHint);
  if (source.startsWith("<svg"))
    return new File([source], pastedFilename("svg"), { type: "image/svg+xml" });
  const comma = source.indexOf(",");
  const [type = "", ...parameters] = source.slice(5, comma).toLowerCase().split(";");
  if (comma === -1 || !imageTypes.includes(type)) throw Error(fileHint);
  const payload = source.slice(comma + 1);
  let parts: BlobPart[];
  if (parameters.includes("base64")) {
    const binary = atob(decodeURIComponent(payload));
    parts = [Uint8Array.from(binary, (char) => char.charCodeAt(0))];
  } else {
    parts = payload
      .split(/((?:%[\da-f]{2})+)/i)
      .map((part, index) =>
        index % 2
          ? Uint8Array.from(part.match(/[\da-f]{2}/gi) ?? [], (hex) => parseInt(hex, 16))
          : part,
      );
  }
  const extension = type === "image/svg+xml" ? "svg" : type.slice(6);
  return new File(parts, pastedFilename(extension), { type });
}

function checkFile(file: File, fileHint: string) {
  if (!file.size || file.size > maxIconBytes || !imageTypes.includes(file.type))
    throw Error(fileHint);
  return file;
}

async function checkImage(
  file: File,
  preview: HTMLImageElement | null,
  decodeErrorMessage: string,
) {
  const image = preview ?? new Image();
  const url = preview ? undefined : URL.createObjectURL(file);
  try {
    if (url) image.src = url;
    await image.decode();
  } catch {
    throw Error(decodeErrorMessage);
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

export default function IconSettings({
  groups,
  settings,
  close,
  busy,
  setBusy,
}: {
  groups: string[];
  settings: Models["Preferences"];
  close: () => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const { backend } = useApp();
  const fileHint = t("proxyView.iconFileHint");
  const pastedFilename = (ext: string) => t("proxyView.iconPastedFile", { ext });
  const [initial] = useState(() => groupIcons(settings, backend.id));
  const [size, setSize] = useState(String(initial.size));
  const [margin, setMargin] = useState(String(initial.margin));
  const [removed, setRemoved] = useState<Record<string, null>>({});
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<File | string | Error | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    group?: string;
    address?: string;
    size?: string;
    margin?: string;
  }>({});
  const groupRef = useRef<HTMLButtonElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const sizeRef = useRef<HTMLInputElement | null>(null);
  const marginRef = useRef<HTMLInputElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const entries = Object.keys(initial.mappings).filter((group) => !Object.hasOwn(removed, group));
  const current = Object.hasOwn(removed, name) ? undefined : initial.mappings[name];
  const stored = draft === null && current && isStoredIcon(current) ? current : undefined;
  const address =
    draft === null ? (stored ? "" : (current ?? "")) : typeof draft === "string" ? draft : "";
  const file = draft instanceof File ? draft : undefined;
  const preview = useRef<HTMLImageElement | null>(null);
  const previewFile = useCallback(
    (image: HTMLImageElement | null) => {
      if (!file || !image) return;
      const url = URL.createObjectURL(file);
      preview.current = image;
      image.src = url;
      return () => {
        preview.current = null;
        URL.revokeObjectURL(url);
      };
    },
    [file],
  );

  function edit(group: string) {
    if (group !== name && (name || !group)) setDraft(null);
    setName(group);
    setError(null);
    setFieldErrors((current) => ({ ...current, group: undefined }));
  }

  function choose(image?: File | string) {
    if (!image || busy) return;
    try {
      setDraft(
        checkFile(
          typeof image === "string" ? pastedImage(image, fileHint, pastedFilename) : image,
          fileHint,
        ),
      );
      setError(null);
      setFieldErrors((current) => ({ ...current, address: undefined }));
    } catch {
      setDraft(Error(fileHint));
    }
  }

  async function save() {
    const nextFieldErrors: typeof fieldErrors = {};
    const sizeInvalid = !/^\d+$/.test(size) || +size < 12 || +size > 48;
    const marginInvalid = !/^\d+$/.test(margin) || +margin > 24;
    if (sizeInvalid) nextFieldErrors.size = t("proxyView.iconSizeError");
    if (marginInvalid) nextFieldErrors.margin = t("proxyView.iconMarginError");
    if (draft && !name) nextFieldErrors.group = t("proxyView.iconGroupRequired");
    const text = typeof draft === "string" ? draft.trim() : "";
    let upload: File | undefined = file;
    let url: string | undefined;
    if (!upload && text) {
      if (inlineImage.test(text)) {
        try {
          upload = checkFile(pastedImage(text, fileHint, pastedFilename), fileHint);
        } catch {
          nextFieldErrors.address = fileHint;
        }
      } else {
        url = remoteIconURL(text);
        if (!url) nextFieldErrors.address = t("proxyView.iconAddressError");
      }
    }
    if (Object.keys(nextFieldErrors).length) {
      setFieldErrors(nextFieldErrors);
      setError(null);
      if (nextFieldErrors.group) groupRef.current?.focus();
      else if (nextFieldErrors.address) addressRef.current?.focus();
      else if (nextFieldErrors.size) sizeRef.current?.focus();
      else if (nextFieldErrors.margin) marginRef.current?.focus();
      return;
    }
    setFieldErrors({});
    try {
      const edits =
        typeof draft === "string" && name && !upload
          ? { ...removed, [name]: url ?? null }
          : removed;
      setBusy(true);
      setError(null);
      if (upload)
        await checkImage(upload, file ? preview.current : null, t("proxyView.iconDecodeError"));
      await updatePreferences(
        {
          ...(Object.keys(edits).length && {
            proxyGroupIcons: { [backend.id]: edits },
          }),
          ...(+size !== initial.size && { proxyGroupIconSize: +size }),
          ...(+margin !== initial.margin && { proxyGroupIconMargin: +margin }),
        },
        upload && { backendId: backend.id, group: name, file: upload },
      );
      close();
    } catch (problem) {
      setError(problem as Error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <IconSettingsBody>
        <Field
          label={t("proxyView.iconGroupName")}
          layout="stacked"
          error={fieldErrors.group}
          htmlFor="icon-group-select"
        >
          <Combobox
            ref={groupRef}
            id="icon-group-select"
            clearable
            disabled={busy}
            placeholder={t("proxyView.iconGroupPlaceholder")}
            options={[...new Set([...groups, ...entries])]}
            value={name}
            onChange={(next) => edit(next)}
          />
        </Field>

        <Field
          label={t("proxyView.iconAddressLabel")}
          layout="stacked"
          hint={t("proxyView.iconAddressHelp")}
          error={draft instanceof Error ? draft.message : fieldErrors.address}
          htmlFor="icon-url-input"
        >
          <Input
            ref={addressRef}
            id="icon-url-input"
            value={address}
            disabled={busy}
            onChange={(event) => {
              setDraft(event.target.value);
              setError(null);
              setFieldErrors((current) => ({ ...current, address: undefined }));
            }}
            onPaste={(event) => {
              const image =
                event.clipboardData.files[0] ?? event.clipboardData.getData("text/plain").trim();
              if (typeof image === "string" && !inlineImage.test(image)) return;
              event.preventDefault();
              choose(image);
            }}
          />
        </Field>

        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            choose(event.dataTransfer.files[0]);
          }}
        >
          {(file || stored) && (
            <img
              ref={previewFile}
              src={stored}
              alt=""
              width={20}
              height={20}
              className="size-5 object-contain"
            />
          )}
          <span className="truncate">
            {file?.name ?? t(stored ? "proxyView.iconReplace" : "proxyView.iconChoose")}
          </span>
        </Button>

        <input
          hidden
          type="file"
          ref={fileInput}
          accept={imageTypes.join(",")}
          onChange={(event) => {
            choose(event.target.files?.[0]);
            event.target.value = "";
          }}
        />

        <div className="grid grid-cols-2 gap-2">
          <Field label={t("proxyView.iconSizeLabel")} layout="stacked" error={fieldErrors.size}>
            <Input
              ref={sizeRef}
              type="number"
              min={12}
              max={48}
              disabled={busy}
              value={size}
              onChange={(event) => {
                setSize(event.target.value);
                setFieldErrors((current) => ({ ...current, size: undefined }));
              }}
            />
          </Field>
          <Field label={t("proxyView.iconMarginLabel")} layout="stacked" error={fieldErrors.margin}>
            <Input
              ref={marginRef}
              type="number"
              min={0}
              max={24}
              disabled={busy}
              value={margin}
              onChange={(event) => {
                setMargin(event.target.value);
                setFieldErrors((current) => ({ ...current, margin: undefined }));
              }}
            />
          </Field>
        </div>

        {entries.map((group) => (
          <div
            key={group}
            className="surface-inset flex items-center justify-between gap-2 px-2.5 py-1"
          >
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => edit(group)}
            >
              {group}
            </Button>
            <IconBtn
              bare
              tone="destructive"
              disabled={busy}
              label={t("proxyView.iconRemove", { group })}
              onClick={() => {
                setRemoved((previous) => ({ ...previous, [group]: null }));
                if (name === group) edit("");
              }}
            >
              <Trash2 />
            </IconBtn>
          </div>
        ))}

        <Issue error={error} />
      </IconSettingsBody>
      <IconSettingsActions
        close={close}
        save={draft instanceof Error ? undefined : () => void save()}
        busy={busy}
      />
    </>
  );
}
