import { LoaderCircle, Plus, ShieldCheck, UserRound } from "lucide-react";
import { useMemo, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Empty, Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { SearchInput } from "@/components/panel/FilterInput";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { Panel } from "@/components/panel/Panel";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { PasswordInput } from "@/components/ui/Input";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { ApiError, type Backend, type UserRecord } from "@/lib/api";
import { useBackends } from "@/lib/backend-sources";
import { when } from "@/lib/format";
import { useAction, useApp } from "@/lib/queries/context";
import {
  deleteUser,
  resetUserPassword,
  revokeUserSessions,
  useUsers,
} from "@/lib/queries/settings";
import { useMountedRef } from "@/lib/useRequestController";
import { anchor } from "./catalog";
import { UsersRowsSkeleton } from "./SettingsSkeleton";
import { UserEditorDialog } from "./UserEditorDialog";
import { useSettingFocus } from "./useSettingFocus";

type RoleFilter = "all" | "admin" | "user" | "disabled";

function ResetUserPasswordDialog({ user, close }: { user: UserRecord; close: () => void }) {
  const { t } = useI18n();
  const { notice } = useApp();
  const mounted = useMountedRef();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  return (
    <DialogFrame open size="sm" onClose={busy ? undefined : close} showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{t("users.resetPasswordTitle", { username: user.username })}</DialogTitle>
        <DialogDescription>{t("users.resetPasswordDesc")}</DialogDescription>
      </DialogHeader>
      <ValidatedForm
        className="flex min-h-0 flex-1 flex-col gap-3"
        serverError={error}
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          if (password.length < 8) {
            setError(
              new ApiError(t("auth.passwordMinLength"), undefined, undefined, 400, "password"),
            );
            return;
          }
          if (password !== confirmPassword) {
            setError(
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
          setBusy(true);
          setError(null);
          try {
            await resetUserPassword(user.id, password);
            if (!mounted.current) return;
            notice(t("users.passwordResetDone", { username: user.username }));
            close();
          } catch (problem) {
            if (mounted.current) setError(problem as Error);
          } finally {
            if (mounted.current) setBusy(false);
          }
        }}
      >
        <DialogBody className="space-y-4">
          <Field
            name="password"
            label={t("account.newPassword")}
            hint={t("auth.passwordHint")}
            required
            layout="stacked"
          >
            <PasswordInput
              name="password"
              autoComplete="new-password"
              autoFocus
              required
              minLength={8}
              maxLength={1024}
              disabled={busy}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setError(null);
              }}
            />
          </Field>
          <Field name="confirmPassword" label={t("auth.confirmPassword")} required layout="stacked">
            <PasswordInput
              name="confirmPassword"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={1024}
              disabled={busy}
              value={confirmPassword}
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                setError(null);
              }}
            />
          </Field>
          <FormIssue />
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
            {t("users.resetPasswordAction")}
          </Button>
        </DialogFooter>
      </ValidatedForm>
    </DialogFrame>
  );
}

export default function Users() {
  const { t } = useI18n();
  const { user: currentUser } = useApp();
  const ask = useConfirmation();
  const action = useAction();
  const usersQuery = useUsers();
  const backendsQuery = useBackends();
  useSettingFocus(!usersQuery.isPending);

  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState<RoleFilter>("all");
  const [editor, setEditor] = useState<{ open: boolean; target?: UserRecord }>({ open: false });
  const [resetTarget, setResetTarget] = useState<UserRecord | null>(null);

  const allUsers = usersQuery.data ?? [];
  const allBackends = backendsQuery.data ?? [];
  const backendMap = useMemo(() => {
    const map = new Map<string, Backend>();
    for (const b of allBackends) map.set(b.id, b);
    return map;
  }, [allBackends]);

  const activeAdminCount = useMemo(
    () => allUsers.filter((u) => u.role === "admin" && !u.disabled).length,
    [allUsers],
  );

  const filtered = useMemo(() => {
    const needle = term.trim().toLowerCase();
    return allUsers.filter((item) => {
      if (filter === "admin" && item.role !== "admin") return false;
      if (filter === "user" && item.role !== "user") return false;
      if (filter === "disabled" && !item.disabled) return false;
      if (!needle) return true;
      return (
        item.username.toLowerCase().includes(needle) ||
        item.displayName.toLowerCase().includes(needle)
      );
    });
  }, [allUsers, filter, term]);

  function summarizeAccess(item: UserRecord) {
    if (item.role === "admin") return t("users.accessSummaryAdmin");
    if (item.backendScope === "all") {
      return t("users.accessSummaryAll", {
        perm:
          item.defaultPermission === "operate" ? t("users.permOperate") : t("users.permReadonly"),
      });
    }
    const entries = Object.entries(item.backendPermissions);
    if (entries.length === 0) return null;
    return entries
      .map(([id, perm]) => {
        const name = backendMap.get(id)?.name ?? id;
        const label = perm === "operate" ? t("users.permOperate") : t("users.permReadonly");
        return `${name} (${label})`;
      })
      .join(t("common.listSeparator"));
  }

  return (
    <>
      <Issue error={usersQuery.error} />
      <Panel
        title={t("users.panelTitle")}
        bodyClassName="entity-list stack"
        actions={
          <Button id={anchor("users")} size="sm" onClick={() => setEditor({ open: true })}>
            <Plus aria-hidden />
            {t("users.addButton")}
          </Button>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            wrapperClassName="min-w-40 flex-1"
            placeholder={t("users.searchPlaceholder")}
            aria-label={t("users.searchPlaceholder")}
            value={term}
            onChangeText={setTerm}
          />
          <Choice
            size="default"
            shape="pill"
            className="w-auto min-w-32"
            aria-label={t("users.filterAria")}
            value={filter}
            onValueChange={(next) => setFilter(next as RoleFilter)}
            options={[
              { value: "all", label: t("users.filterAll") },
              { value: "admin", label: t("users.roleAdmin") },
              { value: "user", label: t("users.roleUser") },
              { value: "disabled", label: t("users.statusDisabled") },
            ]}
          />
        </div>

        {usersQuery.isLoading ? (
          <UsersRowsSkeleton />
        ) : usersQuery.isError ? (
          <Button variant="outline" onClick={() => void usersQuery.refetch()}>
            {t("users.reload")}
          </Button>
        ) : filtered.length === 0 ? (
          <Empty>{t("users.empty")}</Empty>
        ) : (
          <InsetList>
            {filtered.map((item) => {
              const isSelf = item.id === currentUser?.id;
              const isLastAdmin = item.role === "admin" && !item.disabled && activeAdminCount <= 1;
              const protectedAccount = isSelf || isLastAdmin;
              const accessSummary = summarizeAccess(item);

              return (
                <InsetListItem key={item.id} className="entity-row entity-row-wide grid">
                  <div className="entity-icon">
                    {item.role === "admin" ? (
                      <ShieldCheck aria-hidden />
                    ) : (
                      <UserRound aria-hidden />
                    )}
                  </div>
                  <div className="min-w-0 space-y-1 wrap-anywhere">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-sm font-semibold text-foreground">
                        {item.displayName || item.username}
                      </h3>
                      <span className="font-mono text-xs text-muted-foreground">
                        @{item.username}
                      </span>
                      <Tag tone={item.role === "admin" ? "primary" : "muted"}>
                        {item.role === "admin" ? t("users.roleAdmin") : t("users.roleUser")}
                      </Tag>
                      {isSelf && <Tag tone="success">{t("users.selfTag")}</Tag>}
                      {item.disabled && <Tag tone="danger">{t("users.statusDisabled")}</Tag>}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {accessSummary ? (
                        <span>{accessSummary}</span>
                      ) : (
                        <Tag tone="warning">{t("users.noBackendsAssigned")}</Tag>
                      )}
                      {item.lastLoginAt && (
                        <span>{t("users.lastLogin", { time: when(item.lastLoginAt) })}</span>
                      )}
                    </div>
                  </div>
                  <div className="entity-actions">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={action.isPending}
                      onClick={() => setEditor({ open: true, target: item })}
                    >
                      {t("users.editAction")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={action.isPending}
                      onClick={() => setResetTarget(item)}
                    >
                      {t("users.resetPasswordButton")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={action.isPending}
                      onClick={async () => {
                        if (
                          await ask({
                            message: t("users.confirmRevokeSessions", { username: item.username }),
                            tone: "destructive",
                          })
                        ) {
                          action.mutate({
                            run: () => revokeUserSessions(item.id),
                            keys: [],
                            success: t("users.sessionsRevoked", { username: item.username }),
                          });
                        }
                      }}
                    >
                      {t("users.revokeSessionsAction")}
                    </Button>
                    <span
                      data-tooltip-content={
                        isSelf
                          ? t("users.cannotDeleteSelf")
                          : isLastAdmin
                            ? t("users.cannotDeleteLastAdmin")
                            : undefined
                      }
                    >
                      <Button
                        size="sm"
                        variant="ghost"
                        tone="destructive"
                        disabled={action.isPending || protectedAccount}
                        onClick={async () => {
                          if (
                            await ask({
                              message: t("users.confirmDelete", { username: item.username }),
                              tone: "destructive",
                            })
                          ) {
                            action.mutate({
                              run: () => deleteUser(item.id),
                              keys: [],
                              success: t("users.deleted", { username: item.username }),
                            });
                          }
                        }}
                      >
                        {t("common.delete")}
                      </Button>
                    </span>
                  </div>
                </InsetListItem>
              );
            })}
          </InsetList>
        )}
      </Panel>

      {editor.open && (
        <UserEditorDialog
          user={editor.target}
          backends={allBackends}
          isSelf={editor.target?.id === currentUser?.id}
          isLastActiveAdmin={Boolean(
            editor.target &&
              editor.target.role === "admin" &&
              !editor.target.disabled &&
              activeAdminCount <= 1,
          )}
          close={() => setEditor({ open: false })}
        />
      )}

      {resetTarget && (
        <ResetUserPasswordDialog user={resetTarget} close={() => setResetTarget(null)} />
      )}
    </>
  );
}
