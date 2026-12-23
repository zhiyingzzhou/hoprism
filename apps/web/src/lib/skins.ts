export const skins = ["flow", "classic"] as const;
export type Skin = (typeof skins)[number];

const labelKeys = { flow: "app.skin.flow", classic: "app.skin.classic" } as const;
export const skinOptions = skins.map((value) => ({
  value,
  labelKey: labelKeys[value],
}));

export function resolveSkin(value: unknown): Skin {
  return value === "flow" ? "flow" : "classic";
}
