import { arrayMove } from "@dnd-kit/sortable";
import { ArrowDownToLine, ArrowUpToLine } from "lucide-react";
import { Suspense, useMemo, useState } from "react";
import { parse, stringify } from "yaml";
import { Issue } from "@/components/panel/Empty";
import { FilterInput } from "@/components/panel/FilterInput";
import { GroupFields, initialGroup } from "@/components/profiles/GroupFields";
import { firstRule, policyLabels, RuleFields, ruleText } from "@/components/profiles/ProfileRules";
import {
  describeEntry,
  ProfileSequenceList,
  type SequenceRow,
} from "@/components/profiles/ProfileSequenceList";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Textarea";
import { useI18n } from "@/i18n";
import { api, type Models, value } from "@/lib/api";
import { useViewSignal } from "@/lib/useRequestController";
import { ConfigEditor } from "@/views/ConfigEditor";
import { tr } from "../i18n/messages.ts";
import { EditorSkeleton } from "./EditorSkeleton";
import { useProfileDialog } from "./ProfileDialog";
import { SequenceFrame, type SequenceSection } from "./ProfileDialogSkeleton";
import { type SearchOptions, useSearchMatcher } from "./proxies/search";

const emptyEntries: unknown[] = [];

type Sequence = Models["Sequence"];
export type SectionSpec = {
  title: string;
  section: SequenceSection;
  source: Record<string, unknown>;
  nodes: string[];
  ruleHints: Models["RuleHints"];
  sequence?: Sequence;
  save: (sequence: Sequence) => Promise<void>;
};
function nameOf(entry: unknown): string {
  return typeof entry === "string" ? entry : String((entry as { name?: string })?.name || "");
}
function readSequence(text: string): Sequence {
  const item = parse(text);
  if (
    !item ||
    typeof item !== "object" ||
    Array.isArray(item) ||
    !["prepend", "append", "delete"].every(
      (key) => item[key] === undefined || Array.isArray(item[key]),
    ) ||
    !Object.keys(item).every((key) => ["prepend", "append", "delete"].includes(key))
  )
    throw Error(tr("editor.sequenceShapeError"));
  return sequenceLists(item);
}
function sequenceLists(item?: Sequence): Sequence {
  return {
    prepend: item?.prepend ?? [],
    append: item?.append ?? [],
    delete: item?.delete ?? [],
  };
}
export default function SequenceEditor({ spec, close }: { spec: SectionSpec; close: () => void }) {
  const { t } = useI18n();
  const initial = useMemo(() => sequenceLists(spec.sequence), [spec.sequence]);
  const [seq, setSeq] = useState(initial),
    [codeReady, setCodeReady] = useState(false),
    [raw, setRaw] = useState(""),
    [filter, setFilter] = useState(""),
    [options, setOptions] = useState<SearchOptions>({}),
    [ruleDraft, setRuleDraft] = useState(firstRule),
    [group, setGroup] = useState(initialGroup),
    [uri, setURI] = useState(""),
    [error, setError] = useState<Error | null>(null);
  const { advanced, setAdvanced, activity, setActivity } = useProfileDialog();
  const viewSignal = useViewSignal();
  const [adding, setAdding] = useState(false);
  const busy = activity !== null || adding;
  const section = spec.section,
    original = Array.isArray(spec.source[section])
      ? (spec.source[section] as unknown[])
      : emptyEntries,
    base =
      section === "rules"
        ? t("editor.unitRule")
        : section === "proxies"
          ? t("editor.unitProxy")
          : t("editor.unitGroup");
  const match = useSearchMatcher(filter, options);
  const policies = useMemo(() => {
    if (section !== "proxy-groups") return [];
    const fromDraft = new Set([...initial.prepend, ...initial.append, ...original].map(nameOf));
    return [
      ...new Set([
        ...Object.keys(policyLabels),
        ...seq.prepend.map(nameOf),
        ...original.map(nameOf).filter((name) => !seq.delete.includes(name)),
        ...seq.append.map(nameOf),
        ...spec.ruleHints.groups.filter((name) => !fromDraft.has(name)),
        ...spec.nodes,
      ]),
    ];
  }, [section, original, initial, seq, spec]);
  const rows = useMemo(
    () =>
      (
        [
          ["prepend", seq.prepend],
          ["original", original],
          ["append", seq.append],
        ] as const
      )
        .flatMap(([part, entries]) =>
          entries.map((entry, position) => ({
            part,
            position,
            ...describeEntry(entry, section),
          })),
        )
        .filter((row) => match.test(row.name)),
    [seq.prepend, seq.append, original, match, section],
  );
  function toggle(row: SequenceRow) {
    setSeq((current) =>
      row.part === "original"
        ? {
            ...current,
            delete: current.delete.includes(row.name)
              ? current.delete.filter((name) => name !== row.name)
              : [...current.delete, row.name],
          }
        : {
            ...current,
            [row.part]: current[row.part].filter((_, index) => index !== row.position),
          },
    );
  }
  function transfer({ part, position }: SequenceRow) {
    if (part === "original") return;
    const next = part === "prepend" ? "append" : "prepend";
    setSeq((current) => {
      const entry = current[part][position];
      return {
        ...current,
        [part]: current[part].filter((_, index) => index !== position),
        [next]: current[next].includes(entry)
          ? current[next]
          : next === "prepend"
            ? [entry, ...current.prepend]
            : [...current.append, entry],
      };
    });
  }
  async function add(part: "prepend" | "append") {
    if (busy) return;
    setError(null);
    try {
      let entries: unknown[];
      if (section === "rules") {
        entries = [ruleText(ruleDraft)];
      } else if (section === "proxies") {
        setAdding(true);
        entries = await value(
          api.POST("/node-links", { signal: viewSignal(), body: { content: uri } }),
        );
        if (viewSignal().aborted) return;
        setURI("");
      } else {
        if (!String(group.name || "").trim()) throw Error(t("editor.groupNameRequired"));
        const taken = [...original, ...seq.prepend, ...seq.append].some(
          (item) => nameOf(item) === group.name,
        );
        if (taken) throw Error(t("editor.groupNameExists"));
        entries = [group];
      }
      setSeq((current) =>
        section === "rules" && current[part].includes(entries[0])
          ? current
          : {
              ...current,
              [part]:
                part === "prepend"
                  ? [...entries, ...current.prepend]
                  : [...current.append, ...entries],
            },
      );
    } catch (problem) {
      if (!viewSignal().aborted) setError(problem as Error);
    } finally {
      if (!viewSignal().aborted) setAdding(false);
    }
  }
  return (
    <SequenceFrame
      title={spec.title}
      mode={
        <Button
          type="button"
          size="sm"
          disabled={busy || (advanced && !codeReady)}
          onClick={() => {
            try {
              if (advanced) setSeq(readSequence(raw));
              else {
                setRaw(stringify(seq));
                setCodeReady(false);
              }
              setAdvanced(!advanced);
              setError(null);
            } catch (problem) {
              setError(problem as Error);
            }
          }}
        >
          {advanced ? t("editor.modeVisual") : t("editor.modeAdvanced")}
        </Button>
      }
      actions={
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            disabled={busy || (advanced && (!codeReady || !raw.trim()))}
            onClick={async () => {
              setActivity("save");
              setError(null);
              try {
                await spec.save(advanced ? readSequence(raw) : seq);
                close();
              } catch (problem) {
                setError(problem as Error);
              } finally {
                setActivity(null);
              }
            }}
          >
            {t("editor.save")}
          </Button>
        </>
      }
    >
      {advanced ? (
        <div className="code-surface sequence-code-surface">
          <Suspense fallback={<EditorSkeleton label={t("editor.loading")} />}>
            <ConfigEditor
              documentLayout
              title={spec.title}
              value={raw}
              readOnly={busy}
              onChange={(next) => {
                setRaw(next);
                setError(null);
              }}
              onMount={() => setCodeReady(true)}
              onFallbackMount={() => setCodeReady(true)}
            />
          </Suspense>
        </div>
      ) : (
        <div className="sequence-grid">
          <div className={`sequence-form sequence-form-${section}`}>
            <div className="sequence-inputs">
              {section === "rules" ? (
                <RuleFields draft={ruleDraft} change={setRuleDraft} hints={spec.ruleHints} />
              ) : section === "proxies" ? (
                <Textarea
                  rows={9}
                  aria-label={t("editor.nodeLinks")}
                  placeholder={t("editor.nodeLinksPlaceholder")}
                  value={uri}
                  disabled={busy}
                  onChange={(event) => setURI(event.target.value)}
                />
              ) : (
                <GroupFields
                  group={group}
                  change={setGroup}
                  policies={policies}
                  providers={spec.ruleHints.proxyProviders}
                />
              )}
            </div>
            <div className="sequence-actions">
              {(["prepend", "append"] as const).map((part, index) => (
                <Button
                  type="button"
                  className="w-full"
                  key={part}
                  disabled={busy}
                  onClick={() => void add(part)}
                >
                  {index ? <ArrowDownToLine aria-hidden /> : <ArrowUpToLine aria-hidden />}
                  {index
                    ? t("editor.appendItem", { item: base })
                    : t("editor.prependItem", { item: base })}
                </Button>
              ))}
            </div>
          </div>
          <div className="sequence-card">
            <FilterInput
              text={filter}
              changeText={setFilter}
              options={options}
              setOptions={setOptions}
              valid={match.valid}
              label={t("editor.filter")}
              placeholder={t("editor.filter")}
              clearLabel={t("editor.clearFilter")}
            />
            <ProfileSequenceList
              rows={rows}
              deleted={seq.delete}
              reorder={(part, from, to) =>
                setSeq((current) => ({
                  ...current,
                  [part]: arrayMove(current[part], from, to),
                }))
              }
              toggle={toggle}
              transfer={section === "rules" ? transfer : undefined}
            />
          </div>
        </div>
      )}
      <Issue error={error} />
    </SequenceFrame>
  );
}
