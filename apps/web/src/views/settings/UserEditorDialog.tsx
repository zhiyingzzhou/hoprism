import { Copy, Dices, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Empty } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { Segmented } from "@/components/panel/Segmented";
import { Button, IconBtn } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Input, PasswordInput } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { ApiError, type Backend, type BackendPermission, type UserRecord } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { useApp } from "@/lib/queries/context";
import { createUser, updateUser } from "@/lib/queries/settings";
import { useMountedRef } from "@/lib/useRequestController";
import { cn } from "@/lib/utils";

const reservedUsernames = new Set(["anonymous", "system", "all"]);

function generateRandomPassword(length = 16) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
  const maxByte = 256 - (256 % alphabet.length);
  let out = "";
  const buf = new Uint8Array(length);
  while (out.length < length) {
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b < maxByte) {
        out += alphabet[b % alphabet.length];
        if (out.length === length) break;
      }
    }
  }
  return out;
}

export function UserEditorDialog({
  user,
  backends,
  isSelf,
  isLastActiveAdmin,
  close,
}: {
  user?: UserRecord;
  backends: Backend[];
  isSelf: boolean;
  isLastActiveAdmin: boolean;
  close: () => void;
}) {
  const { t } = useI18n();
  const { notice } = useApp();
  const editing = Boolean(user);
  const lockAdminControls = isSelf || isLastActiveAdmin;

  const mounted = useMountedRef();
  const [username, setUsername] = useState(user?.username ?? "");
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRecord["role"]>(user?.role ?? "user");
  const [active, setActive] = useState(!(user?.disabled ?? false));
  const [backendScope, setBackendScope] = useState<UserRecord["backendScope"]>(
    user?.backendScope ?? "selected",
  );
  const [defaultPermission, setDefaultPermission] = useState<BackendPermission>(
    user?.defaultPermission ?? "operate",
  );
  const [backendPermissions, setBackendPermissions] = useState<Record<string, BackendPermission>>(
    () => ({ ...(user?.backendPermissions ?? {}) }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const setAllBackends = (level: "none" | BackendPermission) => {
    if (level === "none") {
      setBackendPermissions({});
      return;
    }
    const next: Record<string, BackendPermission> = {};
    for (const b of backends) next[b.id] = level;
    setBackendPermissions(next);
  };

  return (
    <DialogFrame open size="md" onClose={busy ? undefined : close} showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>
          {editing ? t("users.editTitle", { username: user?.username ?? "" }) : t("users.addTitle")}
        </DialogTitle>
        <DialogDescription>{editing ? t("users.editDesc") : t("users.addDesc")}</DialogDescription>
      </DialogHeader>
      <ValidatedForm
        className="flex min-h-0 flex-1 flex-col gap-3"
        serverError={error}
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const normalized = username.trim().toLowerCase();
          if (
            !editing &&
            (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(normalized) || reservedUsernames.has(normalized))
          ) {
            setError(
              new ApiError(t("auth.usernameInvalid"), undefined, undefined, 400, "username"),
            );
            return;
          }
          if (!editing && password.length < 8) {
            setError(
              new ApiError(t("auth.passwordMinLength"), undefined, undefined, 400, "password"),
            );
            return;
          }
          setBusy(true);
          setError(null);
          try {
            const scopedPermissions =
              role === "admin" || backendScope === "all" ? {} : backendPermissions;
            if (editing && user) {
              await updateUser(user.id, {
                displayName: displayName.trim(),
                role,
                disabled: !active,
                backendScope: role === "admin" ? "all" : backendScope,
                defaultPermission: role === "admin" ? "operate" : defaultPermission,
                backendPermissions: scopedPermissions,
              });
              notice(t("users.updated"));
            } else {
              await createUser({
                username: normalized,
                displayName: displayName.trim() || undefined,
                password,
                role,
                disabled: !active,
                backendScope: role === "admin" ? "all" : backendScope,
                defaultPermission: role === "admin" ? "operate" : defaultPermission,
                backendPermissions: scopedPermissions,
              });
              notice(t("users.created"));
            }
            if (!mounted.current) return;
            close();
          } catch (problem) {
            if (mounted.current) setError(problem as Error);
          } finally {
            if (mounted.current) setBusy(false);
          }
        }}
      >
        <DialogBody className="space-y-5">
          <div className="form-grid">
            <Field
              name="username"
              label={t("auth.username")}
              hint={editing ? undefined : t("auth.usernameHint")}
              required={!editing}
              layout="stacked"
            >
              <Input
                name="username"
                type="text"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={editing || busy}
                required={!editing}
                minLength={2}
                maxLength={32}
                placeholder={t("auth.usernamePlaceholder")}
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  setError(null);
                }}
              />
            </Field>
            <Field name="displayName" label={t("auth.displayName")} layout="stacked">
              <Input
                name="displayName"
                type="text"
                maxLength={64}
                disabled={busy}
                placeholder={t("auth.displayNamePlaceholder")}
                value={displayName}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  setError(null);
                }}
              />
            </Field>
          </div>

          {!editing && (
            <Field
              name="password"
              label={t("users.initialPassword")}
              hint={t("auth.passwordHint")}
              required
              layout="stacked"
              labelAction={
                <div className="ml-auto flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setPassword(generateRandomPassword());
                      setError(null);
                    }}
                  >
                    <Dices aria-hidden />
                    {t("users.generatePassword")}
                  </Button>
                  {password && (
                    <IconBtn
                      bare
                      size="inline"
                      type="button"
                      label={t("users.copyPassword")}
                      onClick={() =>
                        void copyText(password)
                          .then(() => notice(t("users.passwordCopied")))
                          .catch((err) => notice((err as Error).message, "error"))
                      }
                    >
                      <Copy aria-hidden />
                    </IconBtn>
                  )}
                </div>
              }
            >
              <PasswordInput
                name="password"
                autoComplete="new-password"
                disabled={busy}
                required
                minLength={8}
                maxLength={1024}
                placeholder={t("auth.passwordPlaceholder")}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
              />
            </Field>
          )}

          <div className="form-grid">
            <Field
              name="role"
              label={t("users.role")}
              hint={lockAdminControls ? t("users.protectedHint") : undefined}
              layout="stacked"
            >
              <Choice
                className="w-full"
                aria-label={t("users.role")}
                disabled={busy || lockAdminControls}
                value={role}
                onValueChange={(next) => setRole(next as UserRecord["role"])}
                options={[
                  { value: "user", label: t("users.roleUser") },
                  { value: "admin", label: t("users.roleAdmin") },
                ]}
              />
            </Field>
            <Field
              label={t("users.status")}
              hint={active ? t("users.statusActiveDesc") : t("users.statusDisabledDesc")}
              layout="stacked"
            >
              <label
                className={cn(
                  "field-surface flex h-10 items-center justify-between rounded-xl px-3 text-sm font-medium text-foreground",
                  (busy || lockAdminControls) && "cursor-default opacity-60",
                )}
              >
                <span>{active ? t("users.statusEnabled") : t("users.statusDisabled")}</span>
                <Switch
                  aria-label={t("users.status")}
                  checked={active}
                  disabled={busy || lockAdminControls}
                  onCheckedChange={setActive}
                />
              </label>
            </Field>
          </div>

          {role === "admin" ? (
            <p className="surface-inset px-3.5 py-2.5 text-xs text-muted-foreground">
              {t("users.adminAccessNote")}
            </p>
          ) : (
            <section className="space-y-3 border-t border-border/70 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <h3 className="text-xs font-medium text-foreground">
                    {t("users.controllerAccessTitle")}
                  </h3>
                  <p className="text-xs text-muted-foreground">{t("users.controllerAccessDesc")}</p>
                </div>
                <Segmented
                  size="sm"
                  aria-label={t("users.backendScope")}
                  value={backendScope}
                  disabled={busy}
                  onChange={setBackendScope}
                  options={[
                    { value: "selected", label: t("users.scopeSelected") },
                    { value: "all", label: t("users.scopeAll") },
                  ]}
                />
              </div>

              {backendScope === "all" ? (
                <div className="surface-inset flex flex-wrap items-center justify-between gap-3 p-3.5">
                  <div className="space-y-0.5">
                    <span className="text-sm font-medium text-foreground">
                      {t("users.defaultPermission")}
                    </span>
                    <p className="text-xs text-muted-foreground">
                      {t("users.defaultPermissionDesc")}
                    </p>
                  </div>
                  <Segmented
                    size="sm"
                    aria-label={t("users.defaultPermission")}
                    value={defaultPermission}
                    disabled={busy}
                    onChange={setDefaultPermission}
                    options={[
                      { value: "readonly", label: t("users.permReadonly") },
                      { value: "operate", label: t("users.permOperate") },
                    ]}
                  />
                </div>
              ) : backends.length === 0 ? (
                <Empty>{t("users.noBackendsAvailable")}</Empty>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setAllBackends("operate")}
                    >
                      {t("users.allOperate")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setAllBackends("readonly")}
                    >
                      {t("users.allReadonly")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setAllBackends("none")}
                    >
                      {t("users.clearAllBackends")}
                    </Button>
                  </div>
                  <InsetList>
                    {backends.map((item) => {
                      const current: "none" | BackendPermission =
                        backendPermissions[item.id] ?? "none";
                      return (
                        <InsetListItem
                          key={item.id}
                          className="flex-wrap justify-between gap-3 py-2.5"
                        >
                          <div className="min-w-0 wrap-anywhere">
                            <p className="text-sm font-medium text-foreground">{item.name}</p>
                            <p className="font-mono text-xs text-muted-foreground">{item.kind}</p>
                          </div>
                          <Segmented
                            size="sm"
                            aria-label={t("users.controllerPermAria", { name: item.name })}
                            value={current}
                            disabled={busy}
                            onChange={(next) => {
                              setBackendPermissions((prev) => {
                                const copy = { ...prev };
                                if (next === "none") delete copy[item.id];
                                else copy[item.id] = next;
                                return copy;
                              });
                            }}
                            options={[
                              { value: "none", label: t("users.permNone") },
                              { value: "readonly", label: t("users.permReadonly") },
                              { value: "operate", label: t("users.permOperate") },
                            ]}
                          />
                        </InsetListItem>
                      );
                    })}
                  </InsetList>
                </div>
              )}
            </section>
          )}
          <FormIssue />
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
            {editing ? t("common.save") : t("users.createAction")}
          </Button>
        </DialogFooter>
      </ValidatedForm>
    </DialogFrame>
  );
}
