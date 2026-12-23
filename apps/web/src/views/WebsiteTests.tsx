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
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Ellipsis, Globe, Plus, Radar } from "lucide-react";
import { memo, useEffect, useId, useRef, useState } from "react";
import apple from "@/assets/test/apple.svg?raw";
import github from "@/assets/test/github.svg?raw";
import google from "@/assets/test/google.svg?raw";
import youtube from "@/assets/test/youtube.svg?raw";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { DelayBadge } from "@/components/panel/DelayBadge";
import { Empty, Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Panel } from "@/components/panel/Panel";
import { Button, IconBtn } from "@/components/ui/Button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/ContextMenu";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/DropdownMenu";
import { Input } from "@/components/ui/Input";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { Textarea } from "@/components/ui/Textarea";
import { ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { type Models, qc } from "@/lib/api";
import { sourceKey } from "@/lib/backend-sources";
import { type Latency, latencyFailure, testing, untested, validLatency } from "@/lib/delay";
import { useAction, useApp } from "@/lib/queries/context";
import { core } from "@/lib/queries/core";
import { updatePreferences, useSettings } from "@/lib/queries/settings";
import { useViewSignal } from "@/lib/useRequestController";
import { cn, randomId } from "@/lib/utils";
import { SiteTilesShape } from "./HomeSkeletons";

type Site = { uid: string; name: string; url: string; icon: string };
const emptyDelays: Record<string, Latency> = {};
const maxCachedNodes = 20;
function pruneSiteDelay(
  map: Record<string, Record<string, Latency>>,
  uid: string,
): Record<string, Record<string, Latency>> {
  let changed = false;
  const next: Record<string, Record<string, Latency>> = {};
  for (const [nodeName, bucket] of Object.entries(map)) {
    if (Object.hasOwn(bucket, uid)) {
      changed = true;
      const { [uid]: _removed, ...rest } = bucket;
      if (Object.keys(rest).length > 0) next[nodeName] = rest;
    } else {
      next[nodeName] = bucket;
    }
  }
  return changed ? next : map;
}
function setNodeDelay(
  map: Record<string, Record<string, Latency>>,
  targetNode: string,
  uid: string,
  value: Latency,
): Record<string, Record<string, Latency>> {
  const next: Record<string, Record<string, Latency>> = {
    ...map,
    [targetNode]: { ...(map[targetNode] ?? {}), [uid]: value },
  };
  const keys = Object.keys(next);
  if (keys.length > maxCachedNodes) {
    for (const oldest of keys.slice(0, keys.length - maxCachedNodes)) delete next[oldest];
  }
  return next;
}
const defaults: Site[] = ["Apple", "GitHub", "Google", "YouTube"].map((name, index) => ({
  uid: name,
  name,
  url: `https://www.${name.toLowerCase()}.com`,
  icon: [apple, github, google, youtube][index] ?? "",
}));
function iconSource(icon: string) {
  if (icon.trim().startsWith("<svg"))
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(icon)}`;
  if (/^https:\/\/|^data:image\/(?:svg\+xml|png|jpe?g|webp|gif)[;,]/i.test(icon)) return icon;
}
function TestItem({
  site,
  result = untested,
  edit,
  remove,
  test,
  disabled,
}: {
  site: Site;
  result?: Latency;
  edit: () => void;
  remove: () => void;
  test: () => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const sortable = useSortable({ id: site.uid }),
    icon = iconSource(site.icon);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <article
          className="home-site-tile relative"
          ref={sortable.setNodeRef}
          style={{
            transform: CSS.Transform.toString(sortable.transform),
            transition: sortable.transition,
          }}
        >
          {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: dnd-kit sortable.attributes supplies role="button" and tabIndex */}
          <div
            className="home-site-handle"
            {...sortable.attributes}
            {...sortable.listeners}
            aria-label={t("home.websiteTests.dragAria", { name: site.name })}
          >
            <div className="home-site-icon">
              {icon ? (
                <img
                  className={cn((site.icon === apple || site.icon === github) && "dark:invert")}
                  src={icon}
                  alt=""
                  referrerPolicy="no-referrer"
                />
              ) : (
                <Globe aria-hidden />
              )}
            </div>
            <span data-tooltip-content={site.name}>{site.name}</span>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconBtn
                bare
                className="absolute right-0 top-0"
                label={t("common.moreActionsFor", { name: site.name })}
              >
                <Ellipsis aria-hidden />
              </IconBtn>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={edit}>{t("home.websiteTests.edit")}</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={remove}>
                {t("home.websiteTests.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="home-site-result">
            <DelayBadge
              focus="inset"
              value={result}
              unit
              untestedLabel={t("home.websiteTests.untested")}
              className={cn(
                "h-9 w-full justify-center rounded-none px-2 text-xs transition-colors hover:bg-muted",
                result.state === "untested" && "font-sans text-primary-text",
              )}
              action={{
                label: t("home.websiteTests.testAria", { name: site.name }),
                hint:
                  "message" in result
                    ? result.message
                    : t("home.websiteTests.testHint", { name: site.name }),
                disabled,
                run: test,
              }}
            />
          </div>
        </article>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={edit}>{t("home.websiteTests.edit")}</ContextMenuItem>
        <ContextMenuItem variant="destructive" onSelect={remove}>
          {t("home.websiteTests.delete")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
export default memo(function WebsiteTests({
  node,
  routeNode,
}: {
  node?: string;
  routeNode?: string;
}) {
  const cacheNode = routeNode ?? node;
  const { t } = useI18n();
  const { backend } = useApp(),
    settings = useSettings(),
    action = useAction();
  const formId = useId();
  const viewSignal = useViewSignal(backend.sourceVersion);
  const bucketKey = cacheNode ? `${sourceKey(backend)}:${cacheNode}` : "";
  const requests = useRef(new Map<string, AbortController>());
  const batchController = useRef<AbortController | null>(null);
  useEffect(() => {
    const active = requests.current;
    return () => {
      batchController.current?.abort();
      batchController.current = null;
      for (const request of active.values()) request.abort();
      active.clear();
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: switching active proxy node or backend aborts stale probes.
  useEffect(() => {
    batchController.current?.abort();
    batchController.current = null;
    const active = requests.current;
    for (const request of active.values()) request.abort();
    active.clear();
  }, [bucketKey]);
  const [draft, setDraft] = useState<Site | null>(null),
    [fieldErrors, setFieldErrors] = useState<{ name?: string; icon?: string; url?: string }>({}),
    [delaysByNode, setDelaysByNode] = useState<Record<string, Record<string, Latency>>>({});
  const delays = (bucketKey ? delaysByNode[bucketKey] : undefined) ?? emptyDelays;
  const nameRef = useRef<HTMLInputElement>(null);
  const iconRef = useRef<HTMLTextAreaElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const sites = Array.isArray(settings.data?.test_list)
    ? settings.data.test_list.filter(
        (item): item is Site =>
          !!item &&
          typeof item.uid === "string" &&
          typeof item.name === "string" &&
          typeof item.url === "string" &&
          typeof item.icon === "string",
      )
    : defaults;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  function save(nextSites: Site[], onSuccess?: () => void, options?: { optimistic?: boolean }) {
    const previous = options?.optimistic
      ? qc.getQueryData<Models["Preferences"]>(["settings"])
      : undefined;
    if (options?.optimistic) {
      qc.setQueryData<Models["Preferences"]>(["settings"], (old) => ({
        ...(old ?? {}),
        test_list: nextSites,
      }));
    }
    action.mutate(
      {
        run: () => updatePreferences({ test_list: nextSites }),
        keys: [],
      },
      {
        onSuccess,
        onError: options?.optimistic
          ? () => {
              if (previous !== undefined) qc.setQueryData(["settings"], previous);
            }
          : undefined,
      },
    );
  }
  async function test(site: Site, batchSignal?: AbortSignal) {
    if (!node || !bucketKey) return;
    const probeTarget = node;
    const currentBucket = bucketKey;
    requests.current.get(site.uid)?.abort();
    const request = new AbortController();
    const linkedSignal = batchSignal
      ? AbortSignal.any([request.signal, batchSignal, viewSignal()])
      : AbortSignal.any([request.signal, viewSignal()]);
    requests.current.set(site.uid, request);
    setDelaysByNode((previous) => setNodeDelay(previous, currentBucket, site.uid, testing));
    let result: Latency = { state: "error", message: t("home.websiteTests.invalidDelay") };
    try {
      const reply = await core<{ delay: number }>(
        backend,
        "delay",
        {
          name: probeTarget,
          query: { url: site.url, timeout: "5000" },
        },
        linkedSignal,
      );
      if (validLatency(reply.delay, backend.kind)) {
        result = { state: "measured", ms: reply.delay };
      }
    } catch (problem) {
      result = latencyFailure(problem);
    }
    if (requests.current.get(site.uid) === request) requests.current.delete(site.uid);
    if (linkedSignal.aborted) {
      setDelaysByNode((previous) => {
        const current = previous[currentBucket];
        if (current?.[site.uid]?.state !== "testing") return previous;
        const nextBucket = { ...current };
        delete nextBucket[site.uid];
        return { ...previous, [currentBucket]: nextBucket };
      });
      return;
    }
    setDelaysByNode((previous) => setNodeDelay(previous, currentBucket, site.uid, result));
  }
  const open = (site: Site) => {
    setFieldErrors({});
    setDraft(site);
  };
  return (
    <Panel
      icon={<Radar />}
      title={t("home.websiteTests.title")}
      actions={
        <>
          <IconBtn
            disabled={
              !sites.length ||
              !node ||
              Object.values(delays).some((entry) => entry.state === "testing")
            }
            label={t("home.websiteTests.testAll")}
            onClick={async () => {
              batchController.current?.abort();
              const batch = new AbortController();
              batchController.current = batch;
              const signal = AbortSignal.any([batch.signal, viewSignal()]);
              try {
                for (let index = 0; !signal.aborted && index < sites.length; index += 4)
                  await Promise.all(
                    sites.slice(index, index + 4).map((site) => test(site, signal)),
                  );
              } finally {
                if (batchController.current === batch) batchController.current = null;
              }
            }}
          >
            <Radar />
          </IconBtn>
          <IconBtn
            disabled={!settings.data || sites.length >= 64}
            label={t("home.websiteTests.newTest")}
            onClick={() => open({ uid: "", name: "", url: "", icon: "" })}
          >
            <Plus />
          </IconBtn>
        </>
      }
    >
      <Issue error={settings.error} />
      {settings.isLoading ? (
        <LoadingSkeleton kind="cards" label={t("home.websiteTests.loadingList")}>
          <SiteTilesShape />
        </LoadingSkeleton>
      ) : settings.error && !settings.data ? null : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={({ active, over }) => {
            if (!over || active.id === over.id) return;
            const source = sites.findIndex((site) => site.uid === active.id),
              target = sites.findIndex((site) => site.uid === over.id);
            if (source >= 0 && target >= 0) {
              save(arrayMove(sites, source, target), undefined, { optimistic: true });
            }
          }}
        >
          <SortableContext items={sites.map((site) => site.uid)} strategy={rectSortingStrategy}>
            <ScrollArea viewportClassName="home-site-scroll">
              {sites.length === 0 && <Empty size="compact">{t("home.websiteTests.empty")}</Empty>}
              <div className="home-site-grid">
                {sites.map((site) => (
                  <TestItem
                    key={site.uid}
                    site={site}
                    result={delays[site.uid]}
                    edit={() => open(site)}
                    remove={() =>
                      save(
                        sites.filter((item) => item.uid !== site.uid),
                        () => setDelaysByNode((previous) => pruneSiteDelay(previous, site.uid)),
                      )
                    }
                    test={() => void test(site)}
                    disabled={!node}
                  />
                ))}
              </div>
            </ScrollArea>
          </SortableContext>
        </DndContext>
      )}
      {draft && (
        <DialogFrame
          open
          onClose={() => {
            if (!action.isPending) setDraft(null);
          }}
          sheet
          showCloseButton
        >
          <DialogHeader>
            <DialogTitle>
              {draft.uid ? t("home.websiteTests.editTest") : t("home.websiteTests.newTest")}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {draft.uid ? t("home.websiteTests.editDesc") : t("home.websiteTests.newDesc")}
            </DialogDescription>
          </DialogHeader>
          <ValidatedForm
            id={formId}
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              setFieldErrors({});
              const trimmedName = draft.name.trim();
              if (!trimmedName) {
                setFieldErrors({ name: t("home.websiteTests.nameRequired") });
                nameRef.current?.focus();
                return;
              }
              let parsed: URL;
              try {
                parsed = new URL(draft.url);
              } catch {
                setFieldErrors({ url: t("home.websiteTests.urlInvalid") });
                urlRef.current?.focus();
                return;
              }
              if (
                !["https:", "http:"].includes(parsed.protocol) ||
                parsed.username ||
                parsed.password
              ) {
                setFieldErrors({ url: t("home.websiteTests.urlInvalid") });
                urlRef.current?.focus();
                return;
              }
              if (draft.icon.trim() && !iconSource(draft.icon.trim())) {
                setFieldErrors({ icon: t("home.websiteTests.iconInvalid") });
                iconRef.current?.focus();
                return;
              }
              const normalized = {
                ...draft,
                name: trimmedName,
                icon: draft.icon.trim(),
                uid: draft.uid || randomId(),
              };
              const previous = draft.uid ? sites.find((site) => site.uid === draft.uid) : undefined;
              const urlChanged = Boolean(previous && previous.url !== normalized.url);
              save(
                draft.uid
                  ? sites.map((site) => (site.uid === draft.uid ? normalized : site))
                  : [...sites, normalized],
                () => {
                  if (urlChanged) {
                    setDelaysByNode((prev) => pruneSiteDelay(prev, normalized.uid));
                  }
                  setDraft(null);
                },
              );
            }}
          >
            <DialogBody className="form-fields">
              <Field
                label={t("home.websiteTests.fieldName")}
                required
                layout="stacked"
                error={fieldErrors.name}
              >
                <Input
                  ref={nameRef}
                  required
                  maxLength={160}
                  value={draft.name}
                  onChange={(event) => {
                    setDraft({ ...draft, name: event.target.value });
                    setFieldErrors((current) => ({ ...current, name: undefined }));
                  }}
                />
              </Field>
              <Field
                label={t("home.websiteTests.fieldIcon")}
                layout="stacked"
                error={fieldErrors.icon}
              >
                <Textarea
                  ref={iconRef}
                  maxLength={16384}
                  value={draft.icon}
                  onChange={(event) => {
                    setDraft({ ...draft, icon: event.target.value });
                    setFieldErrors((current) => ({ ...current, icon: undefined }));
                  }}
                />
              </Field>
              <Field
                label={t("home.websiteTests.fieldUrl")}
                required
                layout="stacked"
                error={fieldErrors.url}
              >
                <Input
                  ref={urlRef}
                  required
                  type="url"
                  dir="ltr"
                  maxLength={2048}
                  value={draft.url}
                  onChange={(event) => {
                    setDraft({ ...draft, url: event.target.value });
                    setFieldErrors((current) => ({ ...current, url: undefined }));
                  }}
                />
              </Field>
            </DialogBody>
          </ValidatedForm>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={action.isPending}
              onClick={() => setDraft(null)}
            >
              {t("home.websiteTests.cancel")}
            </Button>
            <Button type="submit" form={formId} disabled={action.isPending}>
              {t("home.websiteTests.save")}
            </Button>
          </DialogFooter>
        </DialogFrame>
      )}
    </Panel>
  );
});
