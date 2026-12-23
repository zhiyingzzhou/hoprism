import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = resolve(repoRoot, "apps", "api");
const callerCwd = process.cwd();

const pathFlags = new Set(["from-dir", "out", "manifest"]);

export function resolveGeoIPArgs(argv, cwd = callerCwd) {
  const out = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const eqIdx = arg.indexOf("=");
    if (eqIdx > 0 && arg.startsWith("-")) {
      const flagName = arg.slice(arg.startsWith("--") ? 2 : 1, eqIdx);
      if (pathFlags.has(flagName)) {
        const val = arg.slice(eqIdx + 1);
        out.push(val ? `${arg.slice(0, eqIdx + 1)}${resolve(cwd, val)}` : arg);
        continue;
      }
    }
    if (arg.startsWith("-")) {
      const flagName = arg.slice(arg.startsWith("--") ? 2 : 1);
      if (pathFlags.has(flagName) && i + 1 < argv.length) {
        out.push(arg, argv[i + 1] ? resolve(cwd, argv[i + 1]) : argv[i + 1]);
        i += 1;
        continue;
      }
    }
    out.push(arg);
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  execFileSync("go", ["run", "./cmd/geoip-build", ...resolveGeoIPArgs(process.argv.slice(2))], {
    cwd: apiDir,
    stdio: "inherit",
  });
}
