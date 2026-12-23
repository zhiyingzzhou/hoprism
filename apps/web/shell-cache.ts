import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import type { Plugin } from "vite";

type BootSurfacesManifest = Record<string, Record<string, string>>;

export function offlineShell({
  renderBootSurfaces,
}: {
  renderBootSurfaces?: () => BootSurfacesManifest;
} = {}): Plugin {
  let assetsDir = "assets";
  const brandFiles = new Map<string, { fileName: string; source: Buffer | string }>();
  async function fingerprint(path: string) {
    const data = await readFile(new URL(`./public${path}`, import.meta.url));
    const source = path.endsWith(".webmanifest") ? brandUrls(data.toString()) : data;
    const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
    const fileName = `${assetsDir}/hoprism-${hash}${path}`;
    brandFiles.set(path, { fileName, source });
    return `/${fileName}`;
  }
  function brandUrls(text: string) {
    for (const [path, { fileName }] of brandFiles) {
      text = text.replaceAll(`"${path}"`, `"/${fileName}"`);
    }
    return text;
  }
  return {
    name: "hoprism-offline-shell",
    apply: "build",
    enforce: "post",
    async config(config) {
      assetsDir = config.build?.assetsDir ?? "assets";
      const mark = await fingerprint("/mark.svg");
      await fingerprint("/icon-192.png");
      await fingerprint("/icon-512.png");
      await fingerprint("/icon-maskable-512.png");
      await fingerprint("/apple-touch-icon.png");
      await fingerprint("/manifest.webmanifest");
      await fingerprint("/shell-appearance.js");
      return { define: { __HOPRISM_MARK_URL__: JSON.stringify(mark) } };
    },
    transformIndexHtml: { order: "post", handler: brandUrls },
    buildStart() {
      for (const asset of brandFiles.values()) this.emitFile({ type: "asset", ...asset });
    },
    async generateBundle(_options, bundle) {
      const html = bundle["index.html"];
      const entry = Object.values(bundle).find(
        (file) =>
          file.type === "chunk" && file.isEntry && file.facadeModuleId?.endsWith("/index.html"),
      );
      if (html?.type !== "asset" || entry?.type !== "chunk")
        this.error("Cannot find the built application shell");
      this.emitFile({ type: "asset", fileName: "offline.html", source: html.source });
      const menu = (await readdir(new URL("./public/menu/", import.meta.url)))
        .filter((file) => file.endsWith(".svg"))
        .sort();
      const files = new Set([
        "/offline.html",
        ...menu.map((name) => `/menu/${name}`),
        ...Array.from(brandFiles.values(), ({ fileName }) => `/${fileName}`),
      ]);
      function collect(name: string) {
        const part = bundle[name];
        if (part?.type !== "chunk" || files.has(`/${name}`)) return;
        files.add(`/${name}`);
        for (const stylesheet of part.viteMetadata?.importedCss ?? []) files.add(`/${stylesheet}`);
        for (const dependency of part.imports) collect(dependency);
      }
      collect(entry.fileName);
      // The neutral offline shell and the user’s saved language can differ.
      for (const part of Object.values(bundle)) {
        if (part.type !== "chunk") continue;
        const locale = part.facadeModuleId?.match(/\/i18n\/(zh-CN|en-US)\.ts$/)?.[1];
        if (locale) collect(part.fileName);
      }

      let bootSurfacesSource = "";
      if (renderBootSurfaces) {
        const rawManifest = renderBootSurfaces();
        const brandedManifest: BootSurfacesManifest = {};
        for (const [lang, surfaces] of Object.entries(rawManifest)) {
          brandedManifest[lang] = {};
          for (const [surface, markup] of Object.entries(surfaces)) {
            brandedManifest[lang][surface] = brandUrls(markup);
          }
        }
        bootSurfacesSource = JSON.stringify(brandedManifest);
        this.emitFile({
          type: "asset",
          fileName: "boot-surfaces.json",
          source: bootSurfacesSource,
        });
      }

      const worker = await readFile(new URL("./src/service-worker.js", import.meta.url), "utf8");
      const revisionHash = createHash("sha256")
        .update(html.source)
        .update(await readFile(new URL("./public/shell-appearance.js", import.meta.url)))
        .update(worker);
      for (const name of menu)
        revisionHash.update(await readFile(new URL(`./public/menu/${name}`, import.meta.url)));
      if (bootSurfacesSource) revisionHash.update(bootSurfacesSource);
      const revision = revisionHash.digest("hex").slice(0, 20);
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: worker
          .replace("__HOPRISM_ENTRY__", revision)
          .replace("__HOPRISM_ASSETS__", JSON.stringify(`/${assetsDir}/`))
          .replace("__HOPRISM_SHELL_FILES__", JSON.stringify([...files].sort())),
      });
    },
  };
}
