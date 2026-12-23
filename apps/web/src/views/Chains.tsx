import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { Link2, Trash2, Unlink } from "lucide-react";
import { useState } from "react";
import { Empty, Issue } from "@/components/panel/Empty";
import { NoProfileEmpty } from "@/components/panel/NoProfileEmpty";
import { Panel } from "@/components/panel/Panel";
import { HelpButton } from "@/components/panel/PanelTooltip";
import { keyOf, SortableProxyChainItem } from "@/components/proxies/ProxyChainItem";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { type Models, qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { type ProxyNode, useCore } from "@/lib/queries/core";
import { type Hop, type Profile, useProfiles, useStateInfo } from "@/lib/queries/profiles";
import { ChainCandidates } from "./proxies/ChainCandidates";
import { ChainGroupSelect } from "./proxies/ChainGroupSelect";
import { publishChain } from "./proxies/chain-ops";
import { ChainInstruction, ChainSkeleton } from "./proxies/GroupSkeletons";
import type { ProxyLatency } from "./proxies/useLatency";

type CandidateOptions = {
  latency: ProxyLatency;
  configuredColumns: unknown;
};

function ChainForm({
  mode,
  doc,
  docs,
  state,
  proxies,
  onClose,
  latency,
  configuredColumns,
}: {
  mode: string;
  doc: Profile;
  docs: Profile[];
  state: Models["State"];
  proxies: Record<string, ProxyNode>;
  onClose: () => void;
} & CandidateOptions) {
  const { t } = useI18n();
  const { backend, notice } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    action = useAction();
  const [selectedGroup, setGroup] = useState(() =>
    mode === "global"
      ? "GLOBAL"
      : doc.groups.includes(state.group)
        ? state.group
        : (doc.groups[0] ?? ""),
  );
  const [editHops, setEditHops] = useState<Hop[] | null>(null);
  const group = mode === "global" || doc.groups.includes(selectedGroup) ? selectedGroup : "";
  const ownsChain =
    !!group && state.group === group && state.profile === doc.id && state.hops.length > 0;
  const draft = group ? (editHops ?? (ownsChain ? state.hops : [])) : [];
  const items = draft.map((hop) => {
    const source = docs.find((profile) => profile.id === hop.profile)?.name;
    const duplicate = draft.some((other) => other !== hop && other.node === hop.node);
    const description = duplicate
      ? source
        ? t("chain.hopWithSource", { node: hop.node, source })
        : t("chain.hopUnknownSource", { node: hop.node })
      : hop.node;
    return { id: keyOf(hop), hop, source, duplicate, description };
  });
  const itemIds = items.map((item) => item.id);
  const describeHop = (id: UniqueIdentifier) =>
    items.find((item) => item.id === id)?.description ?? t("chain.hopFallback");
  const applied =
    ownsChain &&
    draft.length === state.hops.length &&
    draft.every((hop, index) => {
      const existing = state.hops[index];
      return Boolean(existing && hop.node === existing.node && hop.profile === existing.profile);
    });
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  function selectGroup(next: string) {
    if (next === group) return;
    setGroup(next);
    setEditHops(null);
  }
  function setDraft(hops: Hop[]) {
    setEditHops(hops);
  }
  function apply(group: string, hops: Hop[]) {
    action.mutate({
      run: async () => {
        try {
          await publishChain(backend, state.version, doc.id, group, hops);
          setEditHops(null);
        } catch (err) {
          void qc.invalidateQueries({ queryKey: sourceQueryKey("state", backend) });
          throw err;
        }
      },
      keys: [],
    });
  }
  function removeChain() {
    if (ownsChain) apply("", []);
    else setEditHops(null);
  }
  function add(hop: Hop) {
    if (draft.some((item) => keyOf(item) === keyOf(hop))) {
      notice(t("chain.duplicateNode"), "info");
      return;
    }
    if (draft.length >= 8) {
      notice(t("chain.maxNodes"), "warning");
      return;
    }
    setDraft([...draft, hop]);
  }
  return (
    <div className="chain-layout">
      <Panel
        className="content-pane"
        title={t(mode === "global" ? "chain.modeGlobal" : "chain.modeRule")}
        titleExtra={
          mode === "global" && (
            <Tag tone="primary" className="max-w-52 truncate">
              {group} ({proxies[group]?.type ?? "—"})
            </Tag>
          )
        }
        actions={
          mode !== "global" && (
            <ChainGroupSelect
              groups={doc.groups}
              proxies={proxies}
              value={group}
              onValueChange={selectGroup}
              disabled={action.isPending}
            />
          )
        }
        headerClassName="chain-panel-heading px-0 pt-0 pb-0"
        bodyClassName="flex min-h-0 flex-1 flex-col p-0 pt-0"
      >
        {group ? (
          <ChainCandidates
            key={group}
            active={doc}
            profiles={docs}
            mode={mode}
            group={group}
            members={proxies[group]?.all ?? []}
            draft={draft}
            disabled={action.isPending}
            add={add}
            latency={latency}
            configuredColumns={configuredColumns}
          />
        ) : (
          <Empty size="compact" className="proxy-no-members">
            {t(doc.groups.length ? "chain.selectRuleHint" : "chain.noSelectableGroups")}
          </Empty>
        )}
      </Panel>
      <Panel
        className="chain-card"
        title={t("chain.configTitle")}
        titleExtra={<HelpButton label={t("chain.helpLabel")}>{t("chain.explanation")}</HelpButton>}
        actions={
          canOp && (
            <div className="flex items-center gap-2">
              {(draft.length > 0 || ownsChain) && (
                <IconBtn
                  bare
                  tone="destructive"
                  label={t("chain.deleteConfig")}
                  disabled={action.isPending}
                  onClick={removeChain}
                >
                  <Trash2 />
                </IconBtn>
              )}
              <span
                className="inline-flex"
                data-tooltip-content={draft.length < 2 ? t("chain.minNodesTooltip") : undefined}
              >
                <Button
                  type="button"
                  size="sm"
                  variant={applied ? "destructive" : "default"}
                  className="min-w-24"
                  disabled={action.isPending || draft.length < 2 || !group}
                  onClick={() => (applied ? removeChain() : apply(group, draft))}
                >
                  {applied ? <Unlink aria-hidden /> : <Link2 aria-hidden />}
                  {t(
                    action.isPending
                      ? "chain.connecting"
                      : applied
                        ? "chain.disconnect"
                        : "chain.connect",
                  )}
                </Button>
              </span>
            </div>
          )
        }
        headerClassName="chain-panel-heading px-0 pt-0 pb-0"
        bodyClassName="flex min-h-0 flex-1 flex-col p-0 pt-0"
      >
        {group && <ChainInstruction hops={draft.length} />}
        <ScrollArea className="chain-workflow-area" contentClassName="chain-workflow-content">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            accessibility={{
              screenReaderInstructions: {
                draggable: t("chain.dndInstructions"),
              },
              announcements: {
                onDragStart: ({ active }) =>
                  t("chain.dndPickedUp", { item: describeHop(active.id) }),
                onDragOver: ({ active, over }) => {
                  if (!over) return t("chain.dndLeftArea", { item: describeHop(active.id) });
                  const position = itemIds.indexOf(String(over.id)) + 1;
                  return t(
                    over.id === active.id ? "chain.dndCurrentPosition" : "chain.dndMovedPosition",
                    { item: describeHop(active.id), position },
                  );
                },
                onDragEnd: ({ active, over }) =>
                  over
                    ? t("chain.dndDropped", {
                        item: describeHop(active.id),
                        position: itemIds.indexOf(String(over.id)) + 1,
                      })
                    : t("chain.dndStayed", { item: describeHop(active.id) }),
                onDragCancel: ({ active }) =>
                  t("chain.dndCancelled", { item: describeHop(active.id) }),
              },
            }}
            onDragEnd={({ active, over }) => {
              if (!over || active.id === over.id) return;
              setDraft(
                arrayMove(
                  draft,
                  itemIds.indexOf(String(active.id)),
                  itemIds.indexOf(String(over.id)),
                ),
              );
            }}
          >
            <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
              <ol className="chain-items">
                {items.map(({ id, hop, source, duplicate, description }, index) => (
                  <SortableProxyChainItem
                    key={id}
                    hop={hop}
                    index={index}
                    count={draft.length}
                    disabled={action.isPending}
                    node={hop.profile === doc.id ? proxies[hop.node] : undefined}
                    source={source}
                    showSource={duplicate}
                    accessibleName={
                      duplicate
                        ? t("chain.hopAccessibleWithIndex", {
                            item: description,
                            position: index + 1,
                          })
                        : description
                    }
                    onRemove={() => setDraft(draft.filter((_, position) => position !== index))}
                  />
                ))}
              </ol>
            </SortableContext>
          </DndContext>
          {!draft.length && (
            <Empty
              size="compact"
              className="chain-empty"
              actions={
                <Button type="button" size="sm" variant="secondary" onClick={onClose}>
                  {t("common.close")}
                </Button>
              }
            >
              {t("chain.emptyNodes")}
            </Empty>
          )}
        </ScrollArea>
      </Panel>
    </div>
  );
}
export default function Chains({
  mode,
  onClose,
  ...options
}: {
  mode: string;
  onClose: () => void;
} & CandidateOptions) {
  const { t } = useI18n();
  const profiles = useProfiles(),
    active = useStateInfo(),
    proxies = useCore<{ proxies: Record<string, ProxyNode> }>("proxies");
  const doc = profiles.data?.find((item) => item.id === active.data?.profile);
  if (profiles.error || active.error || proxies.error)
    return <Issue error={profiles.error || active.error || proxies.error} />;
  if (profiles.isLoading || active.isLoading || proxies.isLoading)
    return (
      <ChainSkeleton configuredColumns={options.configuredColumns} global={mode === "global"} />
    );
  if (!profiles.data || !active.data || !proxies.data)
    return <Empty>{t("chain.configUnavailable")}</Empty>;
  if (!doc) return <NoProfileEmpty count={profiles.data.length} />;
  return (
    <ChainForm
      {...options}
      key={`${doc.id}:${mode}`}
      mode={mode}
      doc={doc}
      docs={profiles.data}
      state={active.data}
      proxies={proxies.data.proxies}
      onClose={onClose}
    />
  );
}
