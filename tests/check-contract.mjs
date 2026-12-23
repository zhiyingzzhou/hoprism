import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const moduleDir = join(root, "apps/api"),
  apiDir = join(root, "packages/api-contract");
const temporary = await mkdtemp(join(tmpdir(), "hoprism-contract-"));
try {
  const policies = join(temporary, "routes.gen.go");
  const config = await readFile(join(moduleDir, "generate.yaml"), "utf8");
  const goOutput = join(temporary, "contract.gen.go"),
    typescriptOutput = join(temporary, "schema.ts");
  const isolated = config.replace(/^output:.*$/m, `output: ${JSON.stringify(goOutput)}`);
  if (isolated === config) throw Error("Expected an output path in apps/api/generate.yaml");
  await writeFile(join(temporary, "generate.yaml"), isolated);
  execFileSync(process.execPath, ["generate.mjs", typescriptOutput, policies], {
    cwd: apiDir,
    stdio: "inherit",
  });
  execFileSync(
    "go",
    [
      "tool",
      "oapi-codegen",
      "-config",
      join(temporary, "generate.yaml"),
      join(apiDir, "openapi.yaml"),
    ],
    { cwd: moduleDir, stdio: "inherit" },
  );
  for (const [expected, actual] of [
    [join(apiDir, "schema.ts"), typescriptOutput],
    [join(moduleDir, "internal/server/routes.gen.go"), policies],
    [join(moduleDir, "internal/contract/contract.gen.go"), goOutput],
  ]) {
    if (!(await readFile(expected)).equals(await readFile(actual)))
      throw Error(`Generated contract differs: ${expected}. Run pnpm generate.`);
  }
  console.log("OpenAPI, Go and TypeScript contracts match.");
} finally {
  await rm(temporary, { recursive: true, force: true });
}
