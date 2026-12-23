import { once } from "node:events";
import http from "node:http";

export async function heldTraffic() {
  const clients = new Set(),
    servers = [];
  const stop = async () => {
    for (const client of clients) client.destroy();
    await Promise.all(
      servers.map(async (server) => {
        const closed = once(server, "close");
        server.close();
        server.closeAllConnections();
        await closed;
      }),
    );
  };
  try {
    for (let index = 0; index < 2; index++) {
      const server = http.createServer((request, response) => {
        if (request.url !== "/hold") return response.writeHead(404).end();
        response.writeHead(200, { "Content-Type": "text/plain" });
        response.write("An owned local connection kept open for this test.\n");
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      servers.push(server);
    }
    const ports = servers.map((server) => server.address().port);
    async function open(index, mixedPort) {
      const target = `127.0.0.1:${ports[index]}`;
      const request = http.get({
        hostname: "127.0.0.1",
        port: mixedPort,
        path: `http://${target}/hold`,
        headers: { Host: target },
        agent: false,
        signal: AbortSignal.timeout(75000),
      });
      clients.add(request);
      request.once("close", () => clients.delete(request));
      request.on("error", () => {});
      const [response] = await once(request, "response");
      response.on("error", () => {});
      response.resume();
      if (response.statusCode !== 200)
        throw Error(`Local held connection failed: ${response.statusCode}`);
    }
    return { ports, open, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
