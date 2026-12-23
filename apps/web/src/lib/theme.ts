export const palettes = {
  flow: {
    light: {
      primary: "#007c6d",
      primaryForeground: "#f8fdfc",
      secondary: "#079b8b",
      foreground: "#171b20",
      muted: "#5e646b",
      error: "#e62b34",
      warning: "#e69825",
      success: "#29a259",
      background: "#f8f9fa",
      paper: "#ffffff",
    },
    dark: {
      primary: "#007668",
      primaryForeground: "#f8fdfc",
      secondary: "#4bc1ad",
      foreground: "#f1f4f6",
      muted: "#a0a5ac",
      error: "#f4514f",
      warning: "#f2af48",
      success: "#50c277",
      background: "#0b0d11",
      paper: "#13161a",
    },
  },
  classic: {
    light: {
      primary: "#005dda",
      primaryForeground: "#ffffff",
      secondary: "#005dda",
      foreground: "#13161c",
      muted: "#5f636d",
      error: "#ea3b48",
      warning: "#e99b2a",
      success: "#36ac62",
      background: "#f3f4f7",
      paper: "#ffffff",
    },
    dark: {
      primary: "#0065dc",
      primaryForeground: "#ffffff",
      secondary: "#69b1ff",
      foreground: "#f0f2f5",
      muted: "#a1a5ac",
      error: "#f4595e",
      warning: "#f2af48",
      success: "#54c57a",
      background: "#0b0c0f",
      paper: "#15171b",
    },
  },
};

type RGB = [number, number, number];

function parseHex(hex: string): RGB | null {
  const digits = hex.trim().replace(/^#/, "");
  if (!/^(?:[\da-f]{3}|[\da-f]{6})$/i.test(digits)) return null;
  const value = Number.parseInt(digits.length === 3 ? digits.replace(/./g, "$&$&") : digits, 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

function formatHex(rgb: RGB) {
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function mix(rgb: RGB, target: number, amount: number): RGB {
  const blend = (channel: number) => Math.round(channel + (target - channel) * amount);
  return [blend(rgb[0]), blend(rgb[1]), blend(rgb[2])];
}

function linear(channel: number) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function luminance([red, green, blue]: RGB) {
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

const minimumContrast = 4.5;
const whiteTextLimit = 1.05 / minimumContrast - 0.05;
const nearBlackTextLimit = (linear(17) + 0.05) * minimumContrast - 0.05;
const lightTint = luminance([227, 227, 227]);
const darkTint = luminance([57, 57, 57]);
const lightSurfaceLimit = (lightTint + 0.05) / minimumContrast - 0.05;
const darkSurfaceLimit = (darkTint + 0.05) * minimumContrast - 0.05;

export function accentForeground(accent: string) {
  const brightness = luminance(parseHex(accent) ?? [0, 0, 0]);
  if (brightness <= whiteTextLimit) return "#fff";
  return brightness >= nearBlackTextLimit ? "#111" : "#000";
}

export function accentHover(accent: string) {
  const rgb = parseHex(accent);
  if (!rgb) return accent;
  const lighter = mix(rgb, 255, 0.1);
  const darker = mix(rgb, 0, 0.1);
  if (luminance(rgb) <= whiteTextLimit)
    return formatHex(luminance(lighter) <= whiteTextLimit ? lighter : darker);
  return formatHex(luminance(darker) >= nearBlackTextLimit ? darker : lighter);
}

export function accentText(accent: string, mode: "light" | "dark") {
  const rgb = parseHex(accent);
  if (!rgb) return accent;
  const dark = mode === "dark";
  const readable = (color: RGB) =>
    dark ? luminance(color) >= darkSurfaceLimit : luminance(color) <= lightSurfaceLimit;
  if (readable(rgb)) return formatHex(rgb);

  const target = dark ? 255 : 0;
  let low = 0;
  let high = 255;
  while (high - low > 1) {
    const step = Math.floor((low + high) / 2);
    if (readable(mix(rgb, target, step / 255))) high = step;
    else low = step;
  }
  return formatHex(mix(rgb, target, high / 255));
}
