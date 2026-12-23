import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import upstreams from "../../tools/upstreams.json" with { type: "json" };

const run = promisify(execFile);
const image = process.env.HOPRISM_TEST_MIHOMO_IMAGE || upstreams.mihomo.image;

export function tunContainer(home, port, headers) {
  const name = `hoprism-test-tun-${randomUUID()}`;
  let created = false;
  const stop = async () => {
    if (created) {
      await run("docker", ["rm", "-f", name]);
      created = false;
    }
  };
  const replace = async (device, netAdmin) => {
    await stop();
    await chmod(home, 0o770);
    await chmod(join(home, "config.yaml"), 0o640);
    await run("docker", [
      "run",
      "-d",
      "--name",
      name,
      "--network",
      "bridge",
      "--user",
      `0:${process.getgid()}`,
      "--read-only",
      "--security-opt",
      "no-new-privileges",
      "--cap-drop",
      "ALL",
      ...(device ? ["--device", "/dev/net/tun:/dev/net/tun"] : []),
      ...(netAdmin ? ["--cap-add", "NET_ADMIN"] : []),
      "-p",
      `127.0.0.1:${port}:${port}`,
      "--mount",
      `type=bind,source=${home},target=/core`,
      image,
      "-d",
      "/core",
      "-f",
      "/core/config.yaml",
    ]);
    created = true;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/configs`, { headers });
        if (response.ok && (await response.json()).tun?.device === "hptest0") return;
      } catch {}
      await delay(150);
    }
    throw Error("Isolated Docker core did not become ready");
  };
  const hasInterface = async (device = "hptest0") =>
    (
      await run("docker", [
        "exec",
        name,
        "sh",
        "-c",
        'test ! -e "$1" || printf present',
        "sh",
        `/sys/class/net/${device}`,
      ])
    ).stdout === "present";
  return { replace, stop, hasInterface };
}
