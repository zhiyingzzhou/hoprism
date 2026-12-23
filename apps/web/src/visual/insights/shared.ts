import { formatNumber } from "../../lib/format.ts";
export const countFormat = { format: formatNumber };

export const known = (input: unknown): input is number =>
  typeof input === "number" && Number.isFinite(input) && input >= 0;
