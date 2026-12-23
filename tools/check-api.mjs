import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const GOLANGCI_LINT_VERSION = "v2.15.0";
export const ACTIONLINT_VERSION = "v1.7.11";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = join(rootDir, "apps", "api");

export function resolveGoToolEnv(baseEnv, gomodcache, defaultGoProxy, zipRelativeSegments) {
  const nextEnv = { ...baseEnv };
  if (typeof nextEnv.GOPROXY === "string" && nextEnv.GOPROXY.trim() !== "") {
    return nextEnv;
  }
  if (!gomodcache) {
    return nextEnv;
  }
  const downloadDir = join(gomodcache, "cache", "download");
  const cachedZip = join(downloadDir, ...zipRelativeSegments);
  if (!existsSync(cachedZip)) {
    return nextEnv;
  }
  const fileProxy = pathToFileURL(downloadDir).href;
  const fallback = (defaultGoProxy || "https://proxy.golang.org,direct").trim();
  nextEnv.GOPROXY = `${fileProxy},${fallback}`;
  return nextEnv;
}

function runOrExit(command, args, cwd, env = process.env) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    env,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function resolveCurrentToolEnv(zipRelativeSegments) {
  const gomodcache = execFileSync("go", ["env", "GOMODCACHE"], {
    cwd: apiDir,
    encoding: "utf8",
  }).trim();
  const defaultGoProxy = execFileSync("go", ["env", "GOPROXY"], {
    cwd: apiDir,
    encoding: "utf8",
  }).trim();
  return resolveGoToolEnv(process.env, gomodcache, defaultGoProxy, zipRelativeSegments);
}

function checkWorkflows() {
  const workflowsDir = join(rootDir, ".github", "workflows");
  const workflowFiles = readdirSync(workflowsDir)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort()
    .map((name) => join(workflowsDir, name));

  const env = resolveCurrentToolEnv([
    "github.com",
    "rhysd",
    "actionlint",
    "@v",
    `${ACTIONLINT_VERSION}.zip`,
  ]);
  runOrExit(
    "go",
    [
      "run",
      `github.com/rhysd/actionlint/cmd/actionlint@${ACTIONLINT_VERSION}`,
      "-pyflakes=",
      ...workflowFiles,
    ],
    rootDir,
    env,
  );
}

function checkApi(lintOnly) {
  const fixtures = ["../../tests/live-network/helper.go", "../../tests/browser/fixtures/webdav.go"];
  const unformatted = execFileSync("gofmt", ["-l", ".", ...fixtures], {
    cwd: apiDir,
    encoding: "utf8",
  }).trim();
  if (unformatted) {
    console.error(`Go files are not gofmt-formatted:\n${unformatted}`);
    process.exit(1);
  }

  const lintEnv = resolveCurrentToolEnv([
    "github.com",
    "golangci",
    "golangci-lint",
    "v2",
    "@v",
    `${GOLANGCI_LINT_VERSION}.zip`,
  ]);

  const linter = `github.com/golangci/golangci-lint/v2/cmd/golangci-lint@${GOLANGCI_LINT_VERSION}`;
  const formatDiff = execFileSync("go", ["run", linter, "fmt", "--diff"], {
    cwd: apiDir,
    env: lintEnv,
    encoding: "utf8",
  });
  if (formatDiff.trim()) {
    console.error(formatDiff);
    process.exit(1);
  }
  runOrExit("go", ["run", linter, "run"], apiDir, lintEnv);
  for (const file of fixtures) runOrExit("go", ["vet", file], apiDir);
  runOrExit(
    "go",
    ["run", linter, "run", "--build-tags=embedweb", "./internal/webui/...", "./cmd/hoprism/..."],
    apiDir,
    lintEnv,
  );
  runOrExit("go", ["vet", "-tags=embedweb", "./..."], apiDir);
  runOrExit(
    "go",
    ["test", "-count=1", "-tags=embedweb", "./internal/webui", "./cmd/hoprism"],
    apiDir,
  );
  if (lintOnly) {
    return;
  }
  runOrExit("go", ["vet", "./..."], apiDir);
  runOrExit("go", ["test", "-race", "-count=1", "./..."], apiDir);
}

function isEntrypoint() {
  const scriptPath = process.argv[1];
  return Boolean(scriptPath) && import.meta.url === pathToFileURL(resolve(scriptPath)).href;
}

if (isEntrypoint()) {
  const args = new Set(process.argv.slice(2));
  if (args.has("--workflows")) {
    checkWorkflows();
  } else {
    checkApi(args.has("--lint-only"));
  }
}
