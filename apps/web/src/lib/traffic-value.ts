const UNITS = ["B", "KB", "MB", "GB", "TB", "PB", "EB", "ZB", "YB"] as const;

export default function trafficValue(value?: number): [string, string] {
  if (value == null || !Number.isFinite(value) || value < 0) return ["—", ""];
  if (value === 0) return ["0.00", "B"];
  if (value < 0.001) return ["<0.001", "B"];
  const step = value < 1 ? 0 : Math.min(Math.floor(Math.log2(value) / 10), UNITS.length - 1);
  const scaled = value / 1024 ** step;
  const formatted = Math.round(scaled) >= 1000 ? scaled.toFixed(0) : scaled.toPrecision(3);
  return [formatted, UNITS[step] ?? "B"];
}
