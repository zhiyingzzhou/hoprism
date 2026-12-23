import type { ReactNode } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { InsetList } from "@/components/panel/InsetList";
import { useI18n } from "@/i18n";
import "./backup-skeleton.css";

export const backupFieldKeys = {
  schedule: "backup.fieldSchedule",
  interval: "backup.fieldInterval",
  onChange: "backup.fieldOnChange",
} as const;

export function BackupSettingsFrame({
  error,
  automatic,
  local,
  webdav,
  snapshots,
  publications,
  children,
}: {
  error?: ReactNode;
  automatic?: ReactNode;
  local: ReactNode;
  webdav?: ReactNode;
  snapshots?: ReactNode;
  publications?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <>
      <div className="grid">
        {error}
        {publications}
        {snapshots && (
          <section className="backup-target" aria-label={t("backup.disasterRecoveryTitle")}>
            <h3>{t("backup.disasterRecoveryTitle")}</h3>
            <p>{t("backup.disasterRecoveryDesc")}</p>
            {snapshots}
          </section>
        )}
        {automatic && (
          <section className="backup-target" aria-label={t("backup.autoTitle")}>
            <h3>{t("backup.autoTitle")}</h3>
            {automatic}
          </section>
        )}
        <section className="backup-target" aria-label={t("backup.manualAria")}>
          <h3>{t("backup.instanceLibraryTitle")}</h3>
          <div className="divide-y divide-border/60">
            <section aria-label={t("backup.localTitle")} className="grid gap-2.5 pb-4">
              <div className="text-sm font-medium text-foreground">{t("backup.localTitle")}</div>
              <p>{t("backup.localDesc")}</p>
              {local}
            </section>
            {webdav && <div className="pt-4">{webdav}</div>}
          </div>
        </section>
      </div>
      {children}
    </>
  );
}

export function WebdavBackupSection({
  actions,
  status,
  children,
}: {
  actions: ReactNode;
  status?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <section aria-label={t("backup.webdavTitle")} className="grid gap-2.5">
      <div className="backup-webdav-head">
        <div className="text-sm font-medium text-foreground">{t("backup.webdavTitle")}</div>
        {status}
      </div>
      <p>{t("backup.webdavDesc")}</p>
      {actions}
      {children}
    </section>
  );
}

export function BackupAutomaticSkeleton({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <LoadingSkeleton
      kind="form"
      label={label ?? t("backup.loadingAutoSettings")}
      className="form-fields backup-auto-placeholders"
    >
      <div className="backup-switch-placeholder" aria-hidden="true">
        {t(backupFieldKeys.schedule)}
        <SkeletonBlock shape="rect" />
      </div>
      <div className="backup-interval-placeholder" aria-hidden="true">
        {t(backupFieldKeys.interval)}
        <SkeletonBlock shape="rect" />
      </div>
      <div className="backup-switch-placeholder" aria-hidden="true">
        {t(backupFieldKeys.onChange)}
        <SkeletonBlock shape="rect" />
      </div>
    </LoadingSkeleton>
  );
}

function BackupToolbarSkeleton({ last }: { last: number }) {
  const buttons = [
    { id: "first", width: 64 },
    { id: "second", width: 78 },
    { id: "last", width: last },
  ];
  return (
    <div className="toolbar wrap" aria-hidden="true">
      {buttons.map((item) => (
        <SkeletonBlock key={item.id} shape="rect" style={{ width: item.width, height: 31 }} />
      ))}
    </div>
  );
}

export function BackupSettingsSkeleton({ managed }: { managed: boolean }) {
  const { t } = useI18n();
  return (
    <BackupSettingsFrame
      automatic={<BackupAutomaticSkeleton label={t("backup.loadingSettings")} />}
      local={<BackupToolbarSkeleton last={80} />}
      snapshots={<SkeletonBlock shape="rect" style={{ width: 110, height: 32 }} />}
      webdav={<WebdavBackupSection actions={<BackupToolbarSkeleton last={92} />} />}
      publications={
        managed && (
          <section className="backup-target">
            <h3>{t("backup.instanceConfigTitle")}</h3>
            <SkeletonBlock shape="text" style={{ width: "85%" }} />
            <BackupToolbarSkeleton last={92} />
          </section>
        )
      }
    />
  );
}

export function BackupFileList({ title, children }: { title?: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="grid gap-1">
      <div className="pb-1 text-xs font-medium text-muted-foreground">
        {title ?? t("backup.historyTitle")}
      </div>
      <InsetList aria-label={t("backup.filesAria")}>{children}</InsetList>
    </div>
  );
}

export function BackupFileRow({
  title,
  metadata,
  actions,
  placeholder = false,
}: {
  title: ReactNode;
  metadata: ReactNode;
  actions: ReactNode;
  placeholder?: boolean;
}) {
  return (
    <li
      className="px-3 py-2.5 transition-colors hover:bg-surface"
      aria-hidden={placeholder || undefined}
      data-backup-placeholder={placeholder ? "" : undefined}
    >
      <div className="break-all text-sm font-medium text-foreground">{title}</div>
      <div className="backup-file-detail">
        <span className="text-xs text-muted-foreground">{metadata}</span>
        <div className="backup-file-actions">{actions}</div>
      </div>
    </li>
  );
}

export function BackupRecordPlaceholders({ local }: { local: boolean }) {
  return ["36%", "29%", "33%"].map((width) => (
    <BackupFileRow
      key={width}
      placeholder
      title={
        <span className="backup-filename-placeholder">
          <span className="backup-placeholder-line">
            <SkeletonBlock style={{ width: "100%", height: 14 }} />
          </span>
          <span className="backup-placeholder-line">
            <SkeletonBlock style={{ width, height: 14 }} />
          </span>
        </span>
      }
      metadata={
        <span className="backup-placeholder-line backup-placeholder-metadata">
          <SkeletonBlock style={{ width: "100%", height: 12 }} />
        </span>
      }
      actions={(local ? ["a1", "a2", "a3", "a4"] : ["a1", "a2"]).map((slot) => (
        <SkeletonBlock key={slot} shape="circle" className="backup-placeholder-action" />
      ))}
    />
  ));
}

export function PublicationRowsSkeleton() {
  const { t } = useI18n();
  return (
    <LoadingSkeleton kind="list" label={t("backup.loadingPublications")}>
      <ul className="divide-y divide-border/60">
        {["44%", "38%", "41%"].map((width) => (
          <li key={width} className="flex items-center gap-3 py-3" aria-hidden="true">
            <SkeletonBlock style={{ width, height: 14 }} />
            <SkeletonBlock shape="rect" className="ml-auto" style={{ width: 52, height: 28 }} />
          </li>
        ))}
      </ul>
    </LoadingSkeleton>
  );
}
