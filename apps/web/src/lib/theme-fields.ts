export const themeFields = [
  {
    key: "accent",
    labelKey: "app.theme.accent",
    slot: "primary",
    tokens: ["--primary"],
  },
  {
    key: "secondary_color",
    labelKey: "app.theme.secondaryColor",
    slot: "secondary",
    tokens: ["--highlight"],
  },
  {
    key: "primary_text",
    labelKey: "app.theme.primaryText",
    slot: "foreground",
    tokens: [
      "--foreground",
      "--card-foreground",
      "--popover-foreground",
      "--sidebar-foreground",
      "--secondary-foreground",
      "--sidebar-accent-foreground",
    ],
  },
  {
    key: "secondary_text",
    labelKey: "app.theme.secondaryText",
    slot: "muted",
    tokens: ["--muted-foreground"],
  },
  {
    key: "info_color",
    labelKey: "app.theme.infoColor",
    slot: "info",
    tokens: ["--info"],
  },
  {
    key: "warning_color",
    labelKey: "app.theme.warningColor",
    slot: "warning",
    tokens: ["--warning"],
  },
  {
    key: "error_color",
    labelKey: "app.theme.errorColor",
    slot: "error",
    tokens: ["--destructive"],
  },
  {
    key: "success_color",
    labelKey: "app.theme.successColor",
    slot: "success",
    tokens: ["--success"],
  },
] as const;

export const fontOptions = [
  {
    value: "system",
    labelKey: "app.theme.fontSystem",
  },
  {
    value: "sans",
    labelKey: "app.theme.fontSans",
  },
  {
    value: "serif",
    labelKey: "app.theme.fontSerif",
  },
  {
    value: "mono",
    labelKey: "app.theme.fontMono",
  },
  {
    value: "custom",
    labelKey: "app.theme.fontCustom",
  },
] as const;
export const hexColor = /^#[\da-f]{6}$/i;
export const localFont = /^[\p{L}\p{M}\p{N} .,'"_()-]{1,160}$/u;

export function validFontFamily(value: unknown): value is string {
  return (
    typeof value === "string" &&
    localFont.test(value) &&
    CSS.supports("font-family", value) &&
    !/^(inherit|initial|revert(?:-layer)?|unset)$/i.test(value.trim())
  );
}
