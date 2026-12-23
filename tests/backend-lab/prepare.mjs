import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { controllers } from "./controllers.mjs";

async function createOnce(file, content) {
  try {
    await writeFile(file, content, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

for (const kind of Object.keys(controllers)) {
  const directory = new URL(`./${kind}/.data/`, import.meta.url);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const key = new URL("secret", directory);
  await createOnce(key, randomBytes(32).toString("hex"));
  const secret = await readFile(key, "utf8");
  if (!/^[a-zA-Z0-9_-]+$/.test(secret)) throw Error(`${kind}/.data/secret 格式无效`);
  if (kind === "honk" || kind === "dae") continue;
  const file = kind === "refind" ? "config.json" : "config.yaml";
  const template = await readFile(new URL(`../${file}`, directory), "utf8");
  if (kind === "refind") {
    const config = JSON.parse(template);
    config.experimental.clash_api.secret = secret;
    await createOnce(new URL(file, directory), `${JSON.stringify(config, null, 2)}\n`);
  } else {
    await createOnce(
      new URL(file, directory),
      `${template.trimEnd()}\nsecret: ${JSON.stringify(secret)}\n`,
    );
  }
}
