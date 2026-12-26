import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { Layers } from "lucide-react";
import { ProfileItem } from "@/components/profiles/ProfileItem";
import type { ProfileAction } from "@/components/profiles/ProfileMenu";
import { ProfileMore } from "@/components/profiles/ProfileMore";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import type { Profile } from "@/lib/queries/profiles";
import { ProfileLibrarySkeleton } from "../ProfileSkeleton";
import { useRuntimeSources } from "../proxies/useRuntimeSources";
import { RuntimeCards } from "./RuntimeCards";

export function ProfileGrid({
  docs,
  group,
  failed,
  loading,
  current,
  batch,
  selected,
  visibleSwitch,
  refreshing,
  hasConsoleError,
  menuFor,
  reorder,
  choose,
  toggle,
  refreshOne,
  globalEditor,
  openConsole,
  canOperate = true,
}: {
  docs: Profile[];
  group?: string;
  failed: boolean;
  loading: boolean;
  current?: string;
  batch: boolean;
  selected: string[];
  visibleSwitch: string;
  refreshing: Set<string>;
  hasConsoleError: boolean;
  menuFor: (item: Profile) => ProfileAction[];
  reorder: (next: Profile[]) => Promise<void>;
  choose: (id: string) => void;
  toggle: (id: string) => void;
  refreshOne: (id: string) => void;
  globalEditor: (id: "merge" | "script") => void;
  openConsole: () => void;
  canOperate?: boolean;
}) {
  const { t } = useI18n();
  // In-sync providers are children of the published profile, not independent subscriptions.
  const published = !!current && docs.some((item) => item.id === current);
  const runtime = useRuntimeSources({ group, discover: !loading && !published });
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  return (
    <ScrollArea
      className="profile-library-area"
      viewportClassName="profile-library"
      contentClassName="profile-library-content"
    >
      {!loading && !published && (
        <RuntimeCards runtime={runtime}>
          {!docs.length && !failed && (
            <div className="profile-pairs">
              <section className="panel-empty card-surface flex min-w-0 items-center gap-4 p-5 text-left">
                <span className="grid size-11 shrink-0 place-items-center rounded-full bg-highlight-soft text-primary-text">
                  <Layers size={20} aria-hidden />
                </span>
                <div className="min-w-0">
                  <h2 data-slot="empty-title" className="text-panel-title font-semibold">
                    {t("profileView.emptyTitle")}
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {t(canOperate ? "profileView.emptyDesc" : "profileView.emptyDescReadonly")}
                  </p>
                </div>
              </section>
            </div>
          )}
        </RuntimeCards>
      )}
      {loading ? (
        <ProfileLibrarySkeleton />
      ) : docs.length > 0 ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={({ active, over }) => {
            if (!canOperate || !over || active.id === over.id) return;
            const from = docs.findIndex((item) => item.id === String(active.id));
            const to = docs.findIndex((item) => item.id === String(over.id));
            if (from < 0 || to < 0) return;
            void reorder(arrayMove(docs, from, to));
          }}
        >
          <SortableContext items={docs.map((item) => item.id)} strategy={rectSortingStrategy}>
            <div className="flow-card-grid profile-grid">
              {docs.map((item) => (
                <ProfileItem
                  key={item.id}
                  item={item}
                  active={current === item.id}
                  batch={batch}
                  selected={selected.includes(item.id)}
                  activating={visibleSwitch === item.id}
                  refreshing={refreshing.has(item.id)}
                  canOperate={canOperate}
                  onSelect={() => {
                    if (!canOperate) return;
                    if (batch) toggle(item.id);
                    else choose(item.id);
                  }}
                  onMark={() => toggle(item.id)}
                  items={menuFor(item)}
                  refresh={() => {
                    if (canOperate) refreshOne(item.id);
                  }}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      ) : null}
      <div className="profile-enhancements">
        <ProfileMore id="Merge" edit={() => globalEditor("merge")} />
        <ProfileMore
          id="Script"
          edit={() => globalEditor("script")}
          showConsole={openConsole}
          hasError={hasConsoleError}
        />
      </div>
    </ScrollArea>
  );
}
