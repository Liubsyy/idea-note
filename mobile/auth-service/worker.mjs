// Cloudflare Workers 入口。
import { handle } from "./service.mjs";

export default { fetch: (request, env) => handle(request, env) };
