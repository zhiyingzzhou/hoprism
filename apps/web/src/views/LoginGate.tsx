import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { Input, PasswordInput } from "@/components/ui/Input";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { ApiError } from "@/lib/api";
import { loginPanel } from "@/lib/queries/settings";
import { GateFrame } from "@/shell/GateFrame";

export function LoginGate() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (seconds <= 0) return;
    const timer = setTimeout(() => setSeconds(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const { t } = useI18n();

  return (
    <GateFrame size="sm" title={t("auth.title")} description={t("auth.localHint")}>
      <ValidatedForm
        serverError={error}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!username.trim() || !password || busy) return;
          setBusy(true);
          setError(null);
          try {
            await loginPanel(username.trim(), password);
            setPassword("");
          } catch (problem) {
            if (problem instanceof ApiError && problem.retryAfter) setSeconds(problem.retryAfter);
            setError(problem as Error);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="space-y-4">
          <Field name="username" label={t("auth.username")} required layout="stacked">
            <Input
              name="username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              required
              maxLength={64}
              placeholder={t("auth.usernamePlaceholder")}
              value={username}
              onChange={(event) => {
                setUsername(event.target.value);
                setError(null);
              }}
            />
          </Field>
          <Field name="password" label={t("auth.password")} required layout="stacked">
            <PasswordInput
              name="password"
              autoComplete="current-password"
              required
              placeholder={t("auth.passwordPlaceholder")}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                setError(null);
              }}
            />
          </Field>
          <FormIssue />
          <Button type="submit" className="w-full" disabled={busy || seconds > 0}>
            {busy && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
            {seconds ? t("auth.retry", { seconds }) : t("auth.login")}
          </Button>
        </div>
      </ValidatedForm>
    </GateFrame>
  );
}
