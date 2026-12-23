import { Mark } from "../components/BrandMark.tsx";
import {
  DisclosureSkeleton,
  LoadingSkeleton,
  SkeletonBlock,
} from "../components/LoadingSkeleton.tsx";
import { useI18n } from "../i18n/index.tsx";
import { GateFrame } from "./GateFrame.tsx";

function FieldPlaceholder({ label, required }: { label: string; required?: boolean }) {
  return (
    <div className="grid min-w-0 gap-(--field-gap)">
      <span
        data-slot="field-label"
        data-required={required ? "true" : undefined}
        className="min-w-0"
      >
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
      </span>
      <SkeletonBlock shape="rect" className="h-10 w-full rounded-xl" />
    </div>
  );
}

/**
 * Form-shaped skeleton matching ControllerForm in first-connect mode while its lazy chunk loads.
 */
export function FirstConnectFormSkeleton({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <LoadingSkeleton kind="form" label={label ?? t("gate.loadingFirstConnect")} className="stack">
      <div className="form-grid" aria-hidden="true">
        <FieldPlaceholder label={t("controller.kind")} />
        <FieldPlaceholder label={t("controller.name")} />
      </div>
      <div className="space-y-1.5" aria-hidden="true">
        <FieldPlaceholder label={t("controller.url")} required />
        <div className="space-y-1.5 pt-0.5">
          <SkeletonBlock className="h-3 w-full" />
          <SkeletonBlock className="h-3 w-2/5" />
        </div>
      </div>
      <div aria-hidden="true">
        <FieldPlaceholder label={t("controller.secret")} />
      </div>
      <DisclosureSkeleton label={t("controller.moreOptions")} />
      <DisclosureSkeleton variant="inset" label={t("controller.dockerHelpTitle")} />
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1" aria-hidden="true">
        <SkeletonBlock shape="rect" className="h-9 w-24 rounded-full" />
        <SkeletonBlock shape="rect" className="h-9 w-32 rounded-full" />
      </div>
    </LoadingSkeleton>
  );
}

/**
 * Standalone first-connect card skeleton for cold HTML and session/backend discovery.
 */
export function FirstConnectGateBoot({ initial = false }: { initial?: boolean }) {
  const { t } = useI18n();
  return (
    <GateFrame
      size="lg"
      bootOutline={initial}
      hideLanguageToggle
      title={t("gate.connectFirstTitle")}
      description={t("gate.connectFirstDesc")}
      footer={
        <span className="inline-flex min-h-7 items-center gap-1.5" aria-hidden="true">
          <span>{t("gate.restoreBackupHint")}</span>
          <SkeletonBlock shape="rect" className="h-4 w-22 rounded-md" />
        </span>
      }
    >
      <FirstConnectFormSkeleton label={initial ? t("ui.boot.starting") : t("ui.boot.connecting")} />
    </GateFrame>
  );
}

/**
 * Standalone initial administrator setup skeleton while SetupGate lazy chunk loads.
 */
export function SetupGateSkeleton({ initial = false }: { initial?: boolean }) {
  const { t } = useI18n();
  return (
    <GateFrame
      size="sm"
      bootOutline={initial}
      hideLanguageToggle
      title={t("auth.setupTitle")}
      description={t("auth.setupDesc")}
    >
      <LoadingSkeleton
        kind="form"
        label={initial ? t("ui.boot.starting") : t("gate.loadingAuth")}
        className="space-y-4"
      >
        <div aria-hidden="true">
          <FieldPlaceholder label={t("auth.username")} required />
        </div>
        <div aria-hidden="true">
          <FieldPlaceholder label={t("auth.password")} required />
        </div>
        <div aria-hidden="true">
          <FieldPlaceholder label={t("auth.confirmPassword")} required />
        </div>
        <SkeletonBlock shape="rect" className="h-9 w-full rounded-full" aria-hidden="true" />
      </LoadingSkeleton>
    </GateFrame>
  );
}

/**
 * Standalone authentication skeleton matching LoginGate while its lazy chunk loads.
 */
export function LoginGateSkeleton({ initial = false }: { initial?: boolean }) {
  const { t } = useI18n();
  return (
    <GateFrame
      size="sm"
      bootOutline={initial}
      hideLanguageToggle
      title={t("auth.title")}
      description={t("auth.localHint")}
    >
      <LoadingSkeleton
        kind="form"
        label={initial ? t("ui.boot.starting") : t("gate.loadingAuth")}
        className="space-y-4"
      >
        <div aria-hidden="true">
          <FieldPlaceholder label={t("auth.username")} required />
        </div>
        <div aria-hidden="true">
          <FieldPlaceholder label={t("auth.password")} required />
        </div>
        <SkeletonBlock shape="rect" className="h-9 w-full rounded-full" aria-hidden="true" />
      </LoadingSkeleton>
    </GateFrame>
  );
}

/**
 * Neutral centered boot card when the server cannot determine the target surface ahead of time.
 */
export function PendingGateBoot({ initial = false }: { initial?: boolean }) {
  const { t } = useI18n();
  return (
    <main
      className="grid min-h-dvh place-items-center p-(--page-gutter) py-8"
      data-boot-outline={initial ? "" : undefined}
    >
      <section data-slot="gate-card" className="card-surface w-full max-w-[26rem] overflow-hidden">
        <header className="border-b border-border/70 px-6 pt-6 pb-5 sm:px-7 sm:pt-7">
          <Mark subtitle />
          <div className="mt-5 space-y-2" aria-hidden="true">
            <SkeletonBlock className="h-6 w-36" />
            <SkeletonBlock className="h-4 w-56" />
          </div>
        </header>
        <div className="px-6 py-5 sm:px-7 sm:py-6">
          <LoadingSkeleton
            kind="form"
            label={initial ? t("ui.boot.starting") : t("gate.loadingAuth")}
            className="space-y-4"
          >
            <div className="space-y-2" aria-hidden="true">
              <SkeletonBlock className="h-3.5 w-20" />
              <SkeletonBlock shape="rect" className="h-10 w-full rounded-xl" />
            </div>
            <div className="space-y-2" aria-hidden="true">
              <SkeletonBlock className="h-3.5 w-24" />
              <SkeletonBlock shape="rect" className="h-10 w-full rounded-xl" />
            </div>
            <div className="flex justify-end pt-1" aria-hidden="true">
              <SkeletonBlock shape="rect" className="h-9 w-28 rounded-full" />
            </div>
          </LoadingSkeleton>
        </div>
      </section>
    </main>
  );
}
