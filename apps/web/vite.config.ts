import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defineConfig } from "vite";
import { offlineShell } from "./shell-cache.ts";
import { I18nProvider, type Language } from "./src/i18n/index.tsx";
import { BootShell } from "./src/shell/BootShell.tsx";
import { type BootSurface, bootSurfaces } from "./src/shell/boot-surface.ts";

function renderBootOutline(language: Language, surface: BootSurface): string {
  return renderToStaticMarkup(
    createElement(I18nProvider, { language }, createElement(BootShell, { surface, initial: true })),
  );
}

function renderBootSurfaces(): Record<Language, Record<BootSurface, string>> {
  const languages: readonly Language[] = ["zh-CN", "en-US"];
  return Object.fromEntries(
    languages.map((language) => [
      language,
      Object.fromEntries(
        bootSurfaces.map((surface) => [surface, renderBootOutline(language, surface)]),
      ) as Record<BootSurface, string>,
    ]),
  ) as Record<Language, Record<BootSurface, string>>;
}

export default defineConfig({
  plugins: [
    react(),
    tailwind(),
    {
      name: "initial-boot-shell",
      transformIndexHtml(html) {
        return html
          .replace("<!--boot-surface-->", "pending")
          .replace(
            "<!--boot-outline-->",
            `<!--boot-outline:start-->${renderBootOutline("zh-CN", "pending")}<!--boot-outline:end-->`,
          );
      },
    },
    {
      name: "entry-css-first",
      apply: "build",
      transformIndexHtml: {
        order: "post",
        handler(html) {
          const stylesheetPattern = /<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi;
          const tags = [...html.matchAll(stylesheetPattern)];
          const entryIndex = tags.findIndex((match) =>
            /href=["'][^"']*\/index-[^"']+\.css["']/i.test(match[0]),
          );
          if (entryIndex <= 0) return html;
          const first = tags[0];
          const entry = tags[entryIndex];
          if (!first || !entry || first.index === undefined || entry.index === undefined) {
            return html;
          }
          const removalPrefix = html.slice(0, entry.index).match(/\r?\n[ \t]*$/)?.[0] ?? "";
          const removeStart = entry.index - removalPrefix.length;
          const withoutEntry =
            html.slice(0, removeStart) + html.slice(entry.index + entry[0].length);
          const shiftedFirstIndex = first.index;
          const indent = html.slice(0, first.index).match(/[ \t]*$/)?.[0] ?? "    ";
          return (
            withoutEntry.slice(0, shiftedFirstIndex) +
            `${entry[0]}\n${indent}` +
            withoutEntry.slice(shiftedFirstIndex)
          );
        },
      },
    },
    offlineShell({ renderBootSurfaces }),
  ],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "loaders",
              test: /\/src\/(?:components\/(?:PageLoader|LazyDialog|LoadingSkeleton|RecoveryView)\.tsx|views\/settings\/dialogs\.ts)$/,
              includeDependenciesRecursively: false,
            },
            {
              name: "react-vendor",
              test: /node_modules\/(react|react-dom|react-router|react-router-dom)\//,
              priority: 30,
            },
            {
              name: "query-vendor",
              test: /node_modules\/@tanstack\/(react-query|query-core)\//,
              priority: 25,
            },
            {
              name: "lucide-vendor",
              test: /node_modules\/lucide-react\//,
              priority: 18,
            },
            {
              name: "dnd-vendor",
              test: /node_modules\/@dnd-kit\//,
              priority: 16,
            },
            {
              name: "ui-utils-vendor",
              test: /node_modules\/(clsx|tailwind-merge|class-variance-authority)\//,
              priority: 15,
            },
            {
              name: "dayjs-vendor",
              test: /node_modules\/dayjs\//,
              priority: 14,
            },
            {
              name: "yaml-vendor",
              test: /node_modules\/yaml\//,
              priority: 13,
            },
            {
              name: "zod-vendor",
              test: /node_modules\/zod\//,
              priority: 12,
            },
          ],
        },
      },
    },
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    host: "127.0.0.1",
    port: 4178,
    strictPort: true,
    proxy: {
      "/api": {
        target: process.env.HOPRISM_DEV_API || "http://127.0.0.1:9280",
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
