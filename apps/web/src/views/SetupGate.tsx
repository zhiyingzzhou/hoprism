import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { Input, PasswordInput } from "@/components/ui/Input";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { ApiError } from "@/lib/api";
import { setupAdmin } from "@/lib/queries/settings";
import { GateFrame } from "@/shell/GateFrame";

const reservedUsernames = new Set(["anonymous", "system", "all"]);

export function SetupGate({ onInitialized }: { onInitialized: () => void }) {
  const { t } = useI18n();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  return (
    <GateFrame size="sm" title={t("auth.setupTitle")} description={t("auth.setupDesc")}>
      <ValidatedForm
        serverError={error}
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const normalized = username.trim().toLowerCase();
          if (
            !/^[a-z0-9][a-z0-9._-]{1,31}$/.test(normalized) ||
            reservedUsernames.has(normalized)
          ) {
            setError(
              new ApiError(t("auth.usernameInvalid"), undefined, undefined, 400, "username"),
            );
            return;
          }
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
            await setupAdmin({
              username: normalized,
              password,
            });
            setPassword("");
            setConfirmPassword("");
          } catch (problem) {
            if (problem instanceof ApiError && problem.code === "ALREADY_INITIALIZED") {
              onInitialized();
              return;
            }
            setError(problem as Error);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="space-y-4">
          <Field
            name="username"
            label={t("auth.username")}
            hint={t("auth.usernameHint")}
            required
            layout="stacked"
          >
            <Input
              name="username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              required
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
          <Field
            name="password"
            label={t("auth.password")}
            hint={t("auth.passwordHint")}
            required
            layout="stacked"
          >
            <PasswordInput
              name="password"
              autoComplete="new-password"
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
          <Field name="confirmPassword" label={t("auth.confirmPassword")} required layout="stacked">
            <PasswordInput
              name="confirmPassword"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={1024}
              placeholder={t("auth.confirmPasswordPlaceholder")}
              value={confirmPassword}
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                setError(null);
              }}
            />
          </Field>
          <FormIssue />
          <Button type="submit" className="w-full" disabled={busy}>
            {busy && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
            {t("auth.setupSubmit")}
          </Button>
        </div>
      </ValidatedForm>
    </GateFrame>
  );
}
