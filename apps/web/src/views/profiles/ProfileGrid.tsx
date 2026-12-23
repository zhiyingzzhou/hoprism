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
import { Empty } from "@/components/panel/Empty";
import { ProfileItem } from "@/components/profiles/ProfileItem";
import type { ProfileAction } from "@/components/profiles/ProfileMenu";
import { ProfileMore } from "@/components/profiles/ProfileMore";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import type { Profile } from "@/lib/queries/profiles";
import { ProfileLibrarySkeleton } from "../ProfileSkeleton";

export function ProfileGrid({
  docs,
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
      ) : (
        <Empty
          icon={<Layers className="text-primary-text" aria-hidden />}
          title={t("profileView.emptyTitle")}
          description={t(canOperate ? "profileView.emptyDesc" : "profileView.emptyDescReadonly")}
        />
      )}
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
