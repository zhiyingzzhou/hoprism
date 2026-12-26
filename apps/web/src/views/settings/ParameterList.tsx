import { SettingGlyph } from "@/components/settings/SettingComp";
import { Tag } from "@/components/ui/Badge";
import { useI18n } from "@/i18n";
import { tr } from "@/i18n/messages";
import { listeners, validPort } from "./proxy-access";

type Row = readonly [label: string, value: unknown];

export function listenerRows(config?: Record<string, unknown>): Row[] {
  const lan = config?.["allow-lan"];
  const bind = config?.["bind-address"];
  return [
    [tr("cfg.labelAllowLan"), lan],
    [
      tr("cfg.bindAddress"),
      lan === false ? "127.0.0.1" : bind === "*" ? tr("cfg.allInterfaces") : bind,
    ],
    ...listeners.map(({ key, label }): Row => {
      const port = config?.[key];
      return [label, port === 0 || validPort(port) ? port : undefined];
    }),
  ];
}

export function ParameterList({
  label,
  rows,
  glyph,
  badge,
  loading = false,
}: {
  label: string;
  rows: readonly Row[];
  glyph?: string;
  badge?: string;
  loading?: boolean;
}) {
  const { t } = useI18n();
  function renderValue(value: unknown) {
    if (typeof value === "boolean")
      return (
        <Tag tone={value ? "success" : "soft"}>
          {t(value ? "cfg.statusEnabled" : "cfg.statusDisabled")}
        </Tag>
      );
    if (typeof value === "number" && value > 0)
      return (
        <span className="font-mono font-semibold text-primary-text tabular-nums">{value}</span>
      );
    if (value === 0)
      return <span className="text-xs text-muted-foreground">{t("cfg.portDisabled")}</span>;
    if (typeof value === "string" && value) return value;
    return glyph ? null : t(loading ? "cfg.reading" : "cfg.notProvided");
  }
  return (
    <section className={glyph ? "surface-inset flex flex-col px-4 py-1" : undefined}>
      {glyph && (
        <h3 className="flex items-center gap-2.5 py-2.5 text-sm font-semibold">
          <SettingGlyph name={glyph} />
          {label}
          {badge && (
            <Tag tone="primary" className="ml-auto">
              {badge}
            </Tag>
          )}
        </h3>
      )}
      <dl
        aria-label={label}
        className={
          glyph
            ? "grid flex-1 auto-rows-fr divide-y divide-border/60 text-sm md:min-h-75"
            : "grid gap-2 text-sm"
        }
      >
        {rows.map(([key, setting]) => {
          const value = renderValue(setting);
          if (value === null) return null;
          return (
            <div
              key={key}
              className={
                glyph
                  ? "flex min-h-10 items-center justify-between gap-3"
                  : "grid grid-cols-2 gap-3"
              }
            >
              <dt className="text-muted-foreground">{key}</dt>
              <dd className={glyph ? "text-right font-medium wrap-anywhere" : "wrap-anywhere"}>
                {value}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
