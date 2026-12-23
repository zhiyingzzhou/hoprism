import { readDeviceSetting } from "@/lib/device-settings";
import { type Field, fields, isField } from "./model";
export type Layout = {
  columns: Field[];
  columnOrder: Field[];
  widths: Partial<Record<Field, number>>;
  cards: boolean;
  list: boolean;
  wide: boolean;
  reverse: boolean;
  group: Field | "";
  sort: Field | "";
  direction: "asc" | "desc";
  lines: Field[][];
};
export const defaultColumns: Field[] = [
  "host",
  "down",
  "up",
  "dlSpeed",
  "ulSpeed",
  "chain",
  "rule",
  "process",
  "start",
  "src",
  "dst",
  "type",
];
export const allColumns = [...new Set([...defaultColumns, ...fields])];
export const columnSizes: Partial<Record<Field, number>> = {
  host: 180,
  down: 96,
  up: 96,
  dlSpeed: 104,
  ulSpeed: 104,
  chain: 280,
  rule: 220,
  process: 180,
  start: 192,
  src: 160,
  dst: 160,
  type: 120,
};
export const compactLines: Field[][] = [
  ["host"],
  ["src", "chain"],
  ["network", "rule", "down", "up"],
];
export const detailedLines: Field[][] = [
  ["host", "destinationPort"],
  ["process", "src"],
  ["rule", "payload"],
  ["chain"],
  ["down", "dlSpeed", "up", "ulSpeed"],
];
export const layoutKey = "hoprism.connections.v3";
export const minWidth = 72,
  maxWidth = 800;
function uniqueFields(input: unknown) {
  return Array.isArray(input) ? [...new Set(input.filter(isField))] : [];
}
export function loadLayout(): Layout {
  const saved = (readDeviceSetting(layoutKey) ??
    readDeviceSetting("hoprism.live.v2") ??
    {}) as Partial<Layout>;
  const columns = uniqueFields(saved.columns ?? readDeviceSetting("hoprism.cols"));
  const widths: Layout["widths"] = {};
  for (const field of fields) {
    const width = saved.widths?.[field];
    if (typeof width === "number" && Number.isFinite(width))
      widths[field] = Math.max(minWidth, Math.min(maxWidth, Math.round(width)));
  }
  const lines = Array.isArray(saved.lines) ? saved.lines.slice(0, 6).map(uniqueFields) : [];
  return {
    columns: columns.length ? columns : defaultColumns,
    columnOrder: [...new Set([...uniqueFields(saved.columnOrder ?? columns), ...allColumns])],
    widths,
    lines: lines.length && lines.some((line) => line.length) ? lines : compactLines,
    cards: saved.cards === true,
    list: saved.list === true && saved.cards !== true,
    wide: saved.wide === true,
    reverse: saved.reverse === true,
    group: isField(saved.group) ? saved.group : "",
    sort: isField(saved.sort) ? saved.sort : "",
    direction: saved.direction === "desc" ? "desc" : "asc",
  };
}
