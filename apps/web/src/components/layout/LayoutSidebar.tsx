import type { useSortable } from "@dnd-kit/sortable";
import {
  FlaskConical,
  Globe,
  Home,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Search,
  Settings,
  Split,
  Wifi,
  X,
} from "lucide-react";
import { type ComponentType, lazy, Suspense, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { Mark } from "@/components/BrandMark";
import { LayoutTraffic } from "@/components/layout/LayoutTraffic";
import { SystemUpdateTrigger } from "@/components/layout/SystemUpdateTrigger";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/ContextMenu";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/Dialog";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/Tooltip";
import { type TranslationKey, useI18n } from "@/i18n";
import { sourceKey } from "@/lib/backend-sources";
import { commandShortcut } from "@/lib/format";
import { pageOptions } from "@/lib/preferences";
import { useApp } from "@/lib/queries/context";
import { updatePreferences, useSettings } from "@/lib/queries/settings";
import { cn } from "@/lib/utils";

const icons = {
  "/": Home,
  "/proxies": Wifi,
  "/profile": Layers,
  "/connections": Globe,
  "/rules": Split,
  "/logs": ScrollText,
  "/unlock": FlaskConical,
  "/settings": Settings,
};
export const items = pageOptions.map((page) => ({
  path: page.value,
  get label() {
    return page.label;
  },
  icon: icons[page.value],
}));

export type ItemProps = {
  item: (typeof items)[number];
  path: string;
  iconMode: string;
  compact: boolean;
  onNavigate?: () => void;
};
export function LayoutItem({
  item,
  path,
  iconMode,
  compact,
  onNavigate,
  sort,
}: ItemProps & { sort?: ReturnType<typeof useSortable> & { transformStyle?: string } }) {
  const { t } = useI18n();
  const displayLabel = t(`nav.${item.path}` as TranslationKey);
  const className = cn(
    "sidebar-link transition-colors duration-(--duration-normal) motion-reduce:transition-none",
    item.path === path
      ? "bg-primary text-primary-foreground shadow-pop"
      : "text-sidebar-foreground classic:text-sidebar-foreground/75 hover:bg-sidebar-accent classic:hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
  );
  const content = (
    <>
      {iconMode !== "disable" &&
        (iconMode === "colorful" ? (
          <img
            alt=""
            className="size-4.5 shrink-0"
            src={`/menu/${item.path === "/" ? "home" : item.path === "/profile" ? "profiles" : item.path.slice(1)}.svg`}
          />
        ) : (
          <item.icon className="size-4.5 shrink-0" aria-hidden />
        ))}
      {!compact && displayLabel}
    </>
  );
  const control = sort ? (
    <Button
      type="button"
      variant="plain"
      className={className}
      aria-label={displayLabel}
      {...sort.attributes}
      {...sort.listeners}
    >
      {content}
    </Button>
  ) : (
    <NavLink
      to={item.path}
      end
      aria-label={displayLabel}
      className={className}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onNavigate?.();
      }}
    >
      {content}
    </NavLink>
  );
  return (
    <li
      ref={sort?.setNodeRef}
      style={
        sort && {
          transform: sort.transformStyle,
          transition: sort.transition,
        }
      }
    >
      {compact ? (
        <Tooltip disableHoverableContent>
          <TooltipTrigger asChild>{control}</TooltipTrigger>
          <TooltipContent side="right" align="center">
            {displayLabel}
          </TooltipContent>
        </Tooltip>
      ) : (
        control
      )}
    </li>
  );
}

const SortableMenu = lazy(() => import("./SortableMenu"));

export function LayoutSidebar({
  narrow,
  mobile,
  collapsed,
  closeMobile,
  restoreNavigationFocus,
  toggleCollapsed,
  openCommands,
  order,
}: {
  narrow: boolean;
  mobile: boolean;
  collapsed: boolean;
  closeMobile: () => void;
  restoreNavigationFocus: () => void;
  toggleCollapsed: () => void;
  openCommands: (trigger: HTMLButtonElement) => void;
  order: string[];
}) {
  const { backend, notice } = useApp();
  const { t } = useI18n();
  const { data: prefs } = useSettings();
  const { pathname } = useLocation();
  const [unlocked, setUnlocked] = useState(false);
  const [drawer, setDrawer] = useState<HTMLElement | null>(null);
  const mode = String(prefs?.menu_icon ?? "monochrome");
  const iconMode = !narrow && collapsed && mode === "disable" ? "monochrome" : mode;
  const save = (menuOrder: string[]) => {
    void updatePreferences({ menuOrder }).catch((error) => notice(error.message, "error"));
  };
  const links = (Entry: ComponentType<ItemProps>) => (
    <ul className="the-menu">
      {order.map((path) => {
        const item = items.find((entry) => entry.path === path);
        return (
          item && (
            <Entry
              key={path}
              path={pathname}
              item={item}
              iconMode={iconMode}
              compact={collapsed && !narrow}
              onNavigate={narrow ? closeMobile : undefined}
            />
          )
        );
      })}
    </ul>
  );
  const content = (
    <>
      <div className="the-logo">
        <Mark subtitle />
        <IconBtn
          bare
          size={narrow ? "toolbar" : "compact"}
          className="sidebar-toggle rounded-lg pointer-coarse:size-11"
          label={
            narrow
              ? t("ui.sidebar.closeNav")
              : collapsed
                ? t("ui.sidebar.expandNav")
                : t("ui.sidebar.collapseNav")
          }
          tooltipSide={!narrow && collapsed ? "right" : undefined}
          onClick={narrow ? closeMobile : toggleCollapsed}
        >
          {narrow ? <X /> : collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </IconBtn>
      </div>
      {!narrow && !collapsed && (
        <Button
          variant="plain"
          className="sidebar-search"
          aria-label={t("nav.shortcut")}
          onClick={(event) => openCommands(event.currentTarget)}
        >
          <Search aria-hidden size={14} />
          <span>{t("ui.sidebar.search")}</span>
          <kbd className="shortcut-key">{commandShortcut()}</kbd>
        </Button>
      )}
      {unlocked && (
        <Tag tone="warning" className="menu-sort-status self-start">
          {t("ui.sidebar.sortMode")}
        </Tag>
      )}
      <ScrollArea
        className="sidebar-scroll-area flex-1"
        viewportClassName="sidebar-nav-scroll"
        contentClassName="sidebar-scroll-content flex min-h-full flex-col gap-3"
        viewportProps={{
          onFocus: ({ currentTarget, target }) => {
            if (
              target === currentTarget ||
              !currentTarget.contains(target) ||
              !target.matches(":focus-visible")
            )
              return;
            const viewport = currentTarget.getBoundingClientRect();
            const focused = target.getBoundingClientRect();
            if (focused.top < viewport.top || focused.bottom > viewport.bottom)
              target.scrollIntoView({ block: "nearest", inline: "nearest" });
          },
        }}
      >
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <nav className="flex-1" aria-label={t("ui.sidebar.mainNav")}>
              {unlocked ? (
                <Suspense fallback={links(LayoutItem)}>
                  <SortableMenu order={order} save={save}>
                    {links}
                  </SortableMenu>
                </Suspense>
              ) : (
                links(LayoutItem)
              )}
            </nav>
          </ContextMenuTrigger>
          <ContextMenuContent container={narrow ? drawer : undefined}>
            {!narrow && (
              <ContextMenuItem onSelect={toggleCollapsed}>
                {collapsed ? t("ui.sidebar.expandNav") : t("ui.sidebar.collapseNav")}
              </ContextMenuItem>
            )}
            <ContextMenuItem onSelect={() => setUnlocked(!unlocked)}>
              {unlocked ? t("ui.sidebar.lockSort") : t("ui.sidebar.unlockSort")}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={order.every((path, index) => path === items[index]?.path)}
              onSelect={() => save(items.map((item) => item.path))}
            >
              {t("ui.sidebar.resetSort")}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <SystemUpdateTrigger compact={!narrow && collapsed} />
        {(!narrow || mobile) && backend.kind !== "dae" && (
          <LayoutTraffic
            key={sourceKey(backend)}
            backend={backend}
            compact={!narrow && collapsed}
            graph={prefs?.traffic_graph !== false}
            memoryAvailable={prefs?.enable_memory_usage !== false}
          />
        )}
      </ScrollArea>
    </>
  );
  return narrow ? (
    <Dialog
      open={mobile}
      onOpenChange={(open) => {
        if (!open) closeMobile();
      }}
    >
      <DialogContent
        ref={setDrawer}
        drawer
        showCloseButton={false}
        id="navigation-drawer"
        aria-label={t("ui.sidebar.mainNav")}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreNavigationFocus();
        }}
        className="sidebar sidebar-drawer top-0 left-0 z-(--z-drawer) m-0 flex flex-col border-r border-border shadow-float motion-safe:data-[state=closed]:slide-out-to-left motion-safe:data-[state=open]:slide-in-from-left"
      >
        <DialogTitle className="sr-only">{t("ui.sidebar.mainNav")}</DialogTitle>
        <DialogDescription className="sr-only">{t("ui.sidebar.drawerDesc")}</DialogDescription>
        {content}
      </DialogContent>
    </Dialog>
  ) : (
    <aside className="sidebar">{content}</aside>
  );
}
