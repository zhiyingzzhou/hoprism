import { LoaderCircle, LogOut, ShieldCheck, UserRound } from "lucide-react";
import { useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Field } from "@/components/panel/Field";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { Input, PasswordInput } from "@/components/ui/Input";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { ApiError } from "@/lib/api";
import { useBackends } from "@/lib/backend-sources";
import { userBackendPermission } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { changeOwnPassword, logoutPanel, updateOwnProfile } from "@/lib/queries/settings";
import { useMountedRef } from "@/lib/useRequestController";

export function AccountDialog({ close }: { close: () => void }) {
  const { t } = useI18n();
  const { user, notice } = useApp();
  const mounted = useMountedRef();
  const ask = useConfirmation();
  const backends = useBackends(Boolean(user));

  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState<Error | null>(null);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<Error | null>(null);

  const [logoutBusy, setLogoutBusy] = useState(false);

  if (!user) return null;

  const isAdmin = user.role === "admin";
  const visibleBackends = backends.data ?? [];
  const busy = profileBusy || passwordBusy || logoutBusy;
  const closeWhenIdle = () => {
    if (!busy) close();
  };

  return (
    <ModalDialog
      open
      title={t("account.title")}
      disableOk
      cancelBtn={t("common.close")}
      loading={busy}
      onCancel={closeWhenIdle}
      onClose={closeWhenIdle}
    >
      <div className="space-y-5">
        <div className="surface-inset flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex min-w-0 items-center gap-3">
            <div className="entity-icon shrink-0">
              {isAdmin ? (
                <ShieldCheck className="size-5" aria-hidden />
              ) : (
                <UserRound className="size-5" aria-hidden />
              )}
            </div>
            <div className="min-w-0 wrap-anywhere">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-foreground">
                  {user.displayName || user.username}
                </span>
                <Tag tone={isAdmin ? "primary" : "muted"}>
                  {isAdmin ? t("users.roleAdmin") : t("users.roleUser")}
                </Tag>
              </div>
              <p className="font-mono text-xs text-muted-foreground">@{user.username}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={logoutBusy}
              onClick={async () => {
                setLogoutBusy(true);
                try {
                  await logoutPanel(false);
                  if (mounted.current) close();
                } catch (error) {
                  if (!mounted.current) return;
                  notice((error as Error).message, "error");
                  setLogoutBusy(false);
                }
              }}
            >
              <LogOut aria-hidden />
              {t("nav.logout")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              tone="destructive"
              disabled={logoutBusy}
              onClick={async () => {
                if (!(await ask({ message: t("account.logoutAllConfirm"), tone: "destructive" })))
                  return;
                setLogoutBusy(true);
                try {
                  await logoutPanel(true);
                  if (mounted.current) close();
                } catch (error) {
                  if (!mounted.current) return;
                  notice((error as Error).message, "error");
                  setLogoutBusy(false);
                }
              }}
            >
              {t("account.logoutAll")}
            </Button>
          </div>
        </div>

        <section className="space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">{t("account.accessTitle")}</h3>
          {isAdmin ? (
            <p className="surface-inset px-3.5 py-2.5 text-xs text-muted-foreground">
              {t("account.accessAdminSummary")}
            </p>
          ) : visibleBackends.length === 0 ? (
            <p className="surface-inset px-3.5 py-2.5 text-xs text-muted-foreground">
              {t("account.accessNoneSummary")}
            </p>
          ) : (
            <InsetList>
              {visibleBackends.map((item) => {
                const perm = userBackendPermission(user, item.id);
                return (
                  <InsetListItem key={item.id} className="justify-between gap-3">
                    <div className="min-w-0 wrap-anywhere">
                      <span className="text-sm font-medium text-foreground">{item.name}</span>
                      <span className="ms-2 font-mono text-xs text-muted-foreground">
                        {item.kind}
                      </span>
                    </div>
                    <Tag tone={perm === "operate" ? "success" : "muted"}>
                      {perm === "operate" ? t("users.permOperate") : t("users.permReadonly")}
                    </Tag>
                  </InsetListItem>
                );
              })}
            </InsetList>
          )}
        </section>

        <section className="space-y-3 border-t border-border/70 pt-4">
          <h3 className="text-xs font-medium text-muted-foreground">{t("account.profileTitle")}</h3>
          <ValidatedForm
            serverError={profileError}
            onSubmit={async (event) => {
              event.preventDefault();
              if (profileBusy) return;
              setProfileBusy(true);
              setProfileError(null);
              try {
                await updateOwnProfile(displayName.trim());
                notice(t("account.profileSaved"));
              } catch (error) {
                setProfileError(error as Error);
              } finally {
                setProfileBusy(false);
              }
            }}
          >
            <div className="flex flex-wrap items-end gap-3">
              <Field
                name="displayName"
                label={t("auth.displayName")}
                layout="stacked"
                className="min-w-48 flex-1"
              >
                <Input
                  name="displayName"
                  type="text"
                  maxLength={64}
                  placeholder={t("auth.displayNamePlaceholder")}
                  value={displayName}
                  onChange={(event) => {
                    setDisplayName(event.target.value);
                    setProfileError(null);
                  }}
                />
              </Field>
              <Button type="submit" size="lg" variant="secondary" disabled={profileBusy}>
                {profileBusy && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
                {t("account.saveProfile")}
              </Button>
            </div>
            <FormIssue />
          </ValidatedForm>
        </section>

        <section className="space-y-3 border-t border-border/70 pt-4">
          <h3 className="text-xs font-medium text-muted-foreground">
            {t("account.passwordTitle")}
          </h3>
          <ValidatedForm
            serverError={passwordError}
            onSubmit={async (event) => {
              event.preventDefault();
              if (passwordBusy) return;
              if (newPassword.length < 8) {
                setPasswordError(
                  new ApiError(
                    t("auth.passwordMinLength"),
                    undefined,
                    undefined,
                    400,
                    "newPassword",
                  ),
                );
                return;
              }
              if (newPassword !== confirmPassword) {
                setPasswordError(
                  new ApiError(
                    t("auth.passwordMismatch"),
                    undefined,
                    undefined,
                    400,
                    "confirmPassword",
                  ),
                );
                return;
              }
              setPasswordBusy(true);
              setPasswordError(null);
              try {
                await changeOwnPassword(currentPassword, newPassword);
                setCurrentPassword("");
                setNewPassword("");
                setConfirmPassword("");
                notice(t("account.passwordSaved"));
              } catch (error) {
                setPasswordError(error as Error);
              } finally {
                setPasswordBusy(false);
              }
            }}
          >
            <div className="space-y-3">
              <Field
                name="currentPassword"
                label={t("account.currentPassword")}
                required
                layout="stacked"
              >
                <PasswordInput
                  name="currentPassword"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(event) => {
                    setCurrentPassword(event.target.value);
                    setPasswordError(null);
                  }}
                />
              </Field>
              <div className="form-grid">
                <Field
                  name="newPassword"
                  label={t("account.newPassword")}
                  hint={t("auth.passwordHint")}
                  required
                  layout="stacked"
                >
                  <PasswordInput
                    name="newPassword"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    maxLength={1024}
                    value={newPassword}
                    onChange={(event) => {
                      setNewPassword(event.target.value);
                      setPasswordError(null);
                    }}
                  />
                </Field>
                <Field
                  name="confirmPassword"
                  label={t("auth.confirmPassword")}
                  required
                  layout="stacked"
                >
                  <PasswordInput
                    name="confirmPassword"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    maxLength={1024}
                    value={confirmPassword}
                    onChange={(event) => {
                      setConfirmPassword(event.target.value);
                      setPasswordError(null);
                    }}
                  />
                </Field>
              </div>
              <FormIssue />
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={busy}>
                  {passwordBusy && (
                    <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
                  )}
                  {t("account.changePassword")}
                </Button>
              </div>
            </div>
          </ValidatedForm>
        </section>
      </div>
    </ModalDialog>
  );
}
