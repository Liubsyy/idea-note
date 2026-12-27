// Node 入口：node node.mjs。对外提供服务时，前面要有一层 HTTPS。
import http from "node:http";
import { handle } from "./service.mjs";

const { PORT = "8788", HOST = "127.0.0.1" } = process.env;

export const server = http.createServer(async (req, res) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) return req.destroy();
    chunks.push(chunk);
  }
  const { method } = req;
  const body = method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks);
  const reply = await handle(new Request(new URL(req.url, "http://localhost"), { method, body }), process.env);
  res.writeHead(reply.status, Object.fromEntries(reply.headers));
  res.end(await reply.text());
});

server.listen(Number(PORT), HOST, () => console.log(`登录服务已启动：http://${HOST}:${PORT}`));
