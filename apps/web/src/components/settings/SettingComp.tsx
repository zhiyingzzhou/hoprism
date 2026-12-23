import {
  ArrowUpCircle,
  BellRing,
  ChevronRight,
  Cpu,
  Database,
  FileClock,
  Globe,
  HardDrive,
  Keyboard,
  Layers,
  LayoutGrid,
  type LucideIcon,
  Network,
  Palette,
  PanelsTopLeft,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Users,
  Wifi,
} from "lucide-react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { Button, IconBtn } from "@/components/ui/Button";

export { HelpButton as SettingHelp } from "@/components/panel/PanelTooltip";

const glyphs: Record<string, [LucideIcon, string]> = {
  tun: [Network, "primary"],
  "allow-lan": [Wifi, "success"],
  ipv6: [Globe, "teal"],
  "unified-delay": [ShieldCheck, "memory"],
  "log-level": [SlidersHorizontal, "upload"],
  ports: [Server, "gray"],
  clashCore: [Cpu, "primary"],
  runtime: [Cpu, "destructive"],
  dns: [Database, "teal"],
  themeMode: [Palette, "memory"],
  language: [Globe, "primary"],
  theme: [Palette, "upload"],
  skin: [Palette, "primary"],
  appearance: [LayoutGrid, "primary"],
  hotkeys: [Keyboard, "gray"],
  backups: [HardDrive, "success"],
  webhooks: [BellRing, "primary"],
  auditLogs: [FileClock, "teal"],
  geoip: [Globe, "teal"],
  systemUpdate: [ArrowUpCircle, "primary"],
  config: [Layers, "memory"],
  controllers: [Server, "primary"],
  users: [Users, "primary"],
  pac: [Globe, "teal"],
  dnsOverride: [Database, "primary"],
  startPage: [PanelsTopLeft, "primary"],
  envType: [Terminal, "gray"],
};

export function SettingGlyph({ name }: { name: string }) {
  const [Icon, tone] = glyphs[name] ?? [SlidersHorizontal, "gray"];
  return (
    <span
      aria-hidden="true"
      style={{ "--glyph-tone": `var(--${tone})` } as CSSProperties}
      className="setting-glyph grid size-7 shrink-0 place-items-center rounded-lg ring-1 ring-border ring-inset classic:ring-0"
    >
      <Icon size={16} strokeWidth={1.6} />
    </span>
  );
}

function dialogTrigger(open: () => void) {
  return (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus({ preventScroll: true });
    open();
  };
}

export function SettingAction({
  label,
  description,
  onClick,
  children,
  disabled,
}: {
  label: string;
  description?: string;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <IconBtn
      bare
      label={label}
      data-tooltip-content={description ?? label}
      onClick={dialogTrigger(onClick)}
      disabled={disabled}
      aria-haspopup="dialog"
    >
      {children}
    </IconBtn>
  );
}

type SettingItemProps = { name: string; label: ReactNode; children?: ReactNode } & (
  | { onClick: () => void; dialog?: boolean; accessory?: never; detail?: never }
  | { accessory?: ReactNode; detail?: ReactNode; onClick?: never; dialog?: never }
);
export function SettingItem({
  name,
  label,
  children,
  onClick,
  accessory,
  detail,
  dialog,
}: SettingItemProps) {
  const text = (
    <>
      <SettingGlyph name={name} />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 text-sm font-medium">
        <span>{label}</span>
        {accessory}
      </span>
    </>
  );
  const row = "w-full items-center gap-x-3.5 px-4 py-3 text-start";
  return onClick ? (
    <li>
      <Button
        focus="inset"
        type="button"
        variant="plain"
        className={`${row} flex transition-colors hover:bg-surface`}
        aria-haspopup={dialog ? "dialog" : undefined}
        onClick={dialog ? dialogTrigger(onClick) : onClick}
      >
        {text}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      </Button>
    </li>
  ) : (
    <li className={row + (detail ? " grid grid-cols-[auto_minmax(0,1fr)_auto]" : " flex")}>
      {text}
      {children}
      {detail && (
        <div className="col-start-2 -col-end-1 flex min-w-0 flex-wrap items-center justify-between gap-x-2 text-xs leading-6 text-muted-foreground">
          {detail}
        </div>
      )}
    </li>
  );
}

export function SettingList({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="setting-group">
      <h2 className="mb-2 px-4 text-xs font-medium text-muted-foreground">{title}</h2>
      <ul className="card-surface divide-y divide-border/70 overflow-hidden" aria-label={title}>
        {children}
      </ul>
    </section>
  );
}
