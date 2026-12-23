import { createRequire } from "node:module";
import { resolve } from "node:path";
import { after } from "node:test";

// Resolve production modules without opening a dev server socket in each test process.
const root = resolve(import.meta.dirname, "../../apps/web");
const web = createRequire(resolve(root, "package.json"));
const { createServer } = await import(web.resolve("vite"));
const server = await createServer({
  root,
  configFile: false,
  resolve: { alias: { "@": resolve(root, "src") } },
  server: { middlewareMode: true, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
export const loadWebModule = (name) => server.ssrLoadModule(`/src/lib/${name}.ts`);
