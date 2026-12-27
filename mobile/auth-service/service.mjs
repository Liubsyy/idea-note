// 登录服务：用应用密钥向 GitHub、Gitee 换取和刷新令牌。密钥不能放进手机应用，所以单独放在这里。
// 不保存、不记录任何令牌，也接触不到仓库内容。

const MAX_BODY = 4096;
/** 登录完成后打开手机应用的地址，要和应用的标识一致。 */
const APP = "com.liubs.ideanote.mobile";

/** expired：登录信息本身有问题，要用户重新登录；其余的错误是服务配置或网络问题。 */
const PLATFORMS = {
  github: {
    name: "GitHub",
    url: "https://github.com/login/oauth/access_token",
    expired: (error) => ["bad_verification_code", "bad_refresh_token"].includes(error),
    login: ({ code, code_verifier, redirect_uri }) => ({ code, code_verifier, redirect_uri }),
  },
  gitee: {
    name: "Gitee",
    url: "https://gitee.com/oauth/token",
    // 实际返回的有 invalid_grant、invalid_grant_validate_token 等。
    expired: (error) => error.startsWith("invalid_grant"),
    login: async ({ code, code_verifier, redirect_uri }, secret) => {
      const real = await unseal(code, code_verifier, secret);
      return real && { grant_type: "authorization_code", code: real, redirect_uri };
    },
  },
};

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const text = (v) => (typeof v === "string" && v ? v : undefined);

export async function handle(request, env, send = fetch) {
  const url = new URL(request.url);
  const [, key, action, ...rest] = url.pathname.split("/");
  const platform = Object.hasOwn(PLATFORMS, key) && PLATFORMS[key];
  const callback = key === "gitee" && action === "callback";
  if (!platform || rest.length || !(callback || action === "token" || action === "refresh")) return json(404, { error: "not_found" });
  if (request.method !== (callback ? "GET" : "POST")) return json(405, { error: "method_not_allowed" });
  const client_id = env[`${key.toUpperCase()}_CLIENT_ID`];
  const client_secret = env[`${key.toUpperCase()}_CLIENT_SECRET`];
  if (!client_id || !client_secret) return json(500, { error: "not_configured" });
  if (callback) return back(url.searchParams, env, client_secret);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return json(413, { error: "too_large" });

  let given;
  try {
    const body = await request.text();
    if (body.length > MAX_BODY) return json(413, { error: "too_large" });
    given = JSON.parse(body) ?? {};
  } catch {
    given = {};
  }
  const needed = action === "token" ? ["code", "code_verifier", "redirect_uri"] : ["refresh_token"];
  if (!needed.every((name) => text(given[name]))) return json(422, { error: "invalid_request" });
  const fields = action === "token"
    ? await platform.login(given, client_secret)
    : { grant_type: "refresh_token", refresh_token: given.refresh_token };
  if (!fields) return json(400, { error: "invalid_code" });

  let reply;
  try {
    const response = await send(platform.url, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": "idea-note-auth" },
      body: new URLSearchParams({ client_id, client_secret, ...fields }).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    reply = await response.json();
  } catch {
    return json(502, { error: `${key}_unreachable` });
  }
  if (!text(reply?.access_token)) {
    const error = text(reply?.error) ?? "unexpected_reply";
    const expired = platform.expired(error);
    // 只记错误代号，方便查配置问题。
    if (!expired) console.error(`${platform.name}: ${error}`);
    return json(expired ? 400 : 502, { error });
  }
  const { access_token, expires_in, refresh_token } = reply;
  return json(200, { access_token, expires_in, refresh_token });
}

/* ------------------------------- Gitee 的回调 ------------------------------ */

// Gitee 没有 PKCE，光有授权码就能来这里换令牌。所以授权码先加密再交给手机，换令牌时要拿出
// 发起登录时生成的 code_verifier（state 是它的摘要），别的应用截到了也没有用。

const encoder = new TextEncoder();
const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const fromBase64 = (value) => Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const digest = async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
const sealKey = async (secret) =>
  crypto.subtle.importKey("raw", await digest(`idea-note callback\n${secret}`), "AES-GCM", false, ["encrypt", "decrypt"]);

async function seal(code, state, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(state) }, await sealKey(secret), encoder.encode(code));
  return toBase64(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
}

async function unseal(sealed, verifier, secret) {
  try {
    const bytes = fromBase64(sealed);
    const additionalData = encoder.encode(toBase64(await digest(verifier)));
    const code = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData }, await sealKey(secret), bytes.slice(12));
    return new TextDecoder().decode(code);
  } catch {
    return undefined;
  }
}

/** 浏览器从 Gitee 回到这里，再转去打开应用。有的浏览器不让网页自己打开应用，所以留一个按钮。 */
async function back(query, env, secret) {
  const state = query.get("state") ?? "";
  const code = query.get("code");
  const result = new URLSearchParams(code ? { code: await seal(code, state, secret), state } : { error: query.get("error") ?? "no_code", state });
  const link = `${env.APP_SCHEME || APP}://login/gitee?${result}`.replaceAll("&", "&amp;");
  const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="refresh" content="0;url=${link}">
<title>返回 Idea Note</title>
<style>
body { margin: 0; min-height: 90vh; display: grid; place-content: center; gap: 20px; padding: 24px; text-align: center; font: 17px/1.6 system-ui, sans-serif; }
a { padding: 13px 28px; border-radius: 14px; background: #4a5fd0; color: #fff; text-decoration: none; }
p { margin: 0; }
</style>
</head>
<body><p>没有自动回到 Idea Note 时，点下面的按钮。</p><a href="${link}">返回 Idea Note</a></body>
</html>`;
  return new Response(page, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}
