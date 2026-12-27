import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../service.mjs";

const env = { GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "密钥", GITEE_CLIENT_ID: "gid", GITEE_CLIENT_SECRET: "码云密钥" };
const post = (path, body) => new Request(`https://auth.test${path}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const platform = (reply) => {
  const seen = [];
  const send = async (url, init) => (seen.push([url, Object.fromEntries(new URLSearchParams(init.body))]), Response.json(reply));
  return { seen, send };
};
const login = { code: "c", code_verifier: "v", redirect_uri: "app://login/github" };

test("换令牌时补上密钥，只返回应用需要的字段", async () => {
  const { seen, send } = platform({ access_token: "ghu_1", expires_in: 28800, refresh_token: "ghr_1", refresh_token_expires_in: 1, scope: "" });
  const r = await handle(post("/github/token", { ...login, client_id: "别的", client_secret: "别的" }), env, send);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual(await r.json(), { access_token: "ghu_1", expires_in: 28800, refresh_token: "ghr_1" });
  assert.deepEqual(seen, [["https://github.com/login/oauth/access_token", { client_id: "id", client_secret: "密钥", ...login }]]);
});

test("刷新令牌", async () => {
  const { seen, send } = platform({ access_token: "ghu_2", refresh_token: "ghr_2" });
  assert.equal((await handle(post("/github/refresh", { refresh_token: "ghr_1" }), env, send)).status, 200);
  assert.deepEqual(seen[0][1], { client_id: "id", client_secret: "密钥", grant_type: "refresh_token", refresh_token: "ghr_1" });
});

test("登录过期和服务自身的问题分得开", async (t) => {
  t.mock.method(console, "error", () => {});
  const status = async (error) => (await handle(post("/github/refresh", { refresh_token: "x" }), env, platform({ error }).send)).status;
  assert.equal(await status("bad_refresh_token"), 400);
  assert.equal(await status("bad_verification_code"), 400);
  assert.equal(await status("incorrect_client_credentials"), 502);
  const down = async () => { throw new Error("断网"); };
  assert.equal((await handle(post("/github/token", login), env, down)).status, 502);
});

test("不合规的请求不会发给 GitHub", async () => {
  const send = () => assert.fail("不该发出去");
  const status = async (request, e = env) => (await handle(request, e, send)).status;
  assert.equal(await status(post("/other", {})), 404);
  assert.equal(await status(new Request("https://auth.test/github/token")), 405);
  assert.equal(await status(post("/github/token", { ...login, code_verifier: undefined })), 422);
  assert.equal(await status(post("/github/token", { ...login, code: { a: 1 } })), 422);
  assert.equal(await status(post("/github/refresh", "不是 JSON")), 422);
  assert.equal(await status(post("/github/refresh", "null")), 422);
  assert.equal(await status(post("/github/refresh", { refresh_token: "x".repeat(5000) })), 413);
  assert.equal(await status(post("/github/token", login), {}), 500);
});

/* Gitee 先回到登录服务，再打开应用。返回应用收到的参数。 */
const verifier = "v".repeat(43);
const state = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
const callback = async (query) => {
  const r = await handle(new Request(`https://auth.test/gitee/callback?${query}`), env, () => assert.fail("不该发出去"));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const page = await r.text();
  const link = page.match(/href="([^"]+)"/)[1].replaceAll("&amp;", "&");
  assert.ok(page.includes('http-equiv="refresh"'));
  assert.ok(link.startsWith("com.liubs.ideanote.mobile://login/gitee?"));
  return { page, params: new URLSearchParams(link.split("?")[1]) };
};
const giteeLogin = { code_verifier: verifier, redirect_uri: "https://auth.test/gitee/callback" };

test("Gitee 登录：授权码加密后交给应用，凭校验值换令牌", async () => {
  const { page, params } = await callback(`code=real-code&state=${state}`);
  assert.equal(params.get("state"), state);
  assert.ok(!page.includes("real-code"));
  const { seen, send } = platform({ access_token: "a", refresh_token: "r", expires_in: 86400, scope: "user_info projects", created_at: 1 });
  const r = await handle(post("/gitee/token", { ...giteeLogin, code: params.get("code") }), env, send);
  assert.deepEqual([r.status, await r.json()], [200, { access_token: "a", expires_in: 86400, refresh_token: "r" }]);
  assert.deepEqual(seen, [["https://gitee.com/oauth/token", {
    client_id: "gid", client_secret: "码云密钥", grant_type: "authorization_code", code: "real-code", redirect_uri: giteeLogin.redirect_uri,
  }]]);
});

test("截到授权码也换不了令牌", async () => {
  const code = (await callback(`code=real-code&state=${state}`)).params.get("code");
  const refused = async (body, e = env) => (await handle(post("/gitee/token", { ...giteeLogin, ...body }), e, () => assert.fail("不该发出去"))).status;
  assert.equal(await refused({ code, code_verifier: "w".repeat(43) }), 400);
  assert.equal(await refused({ code: "real-code" }), 400);
  assert.equal(await refused({ code: code.slice(0, -4) + "AAAA" }), 400);
  assert.equal(await refused({ code }, { ...env, GITEE_CLIENT_SECRET: "别的" }), 400);
});

test("Gitee 取消授权时照样回到应用，网页参数不会变成标签", async () => {
  const { params } = await callback(`error=access_denied&state=${state}`);
  assert.deepEqual([params.get("error"), params.get("state"), params.get("code")], ["access_denied", state, null]);
  const { page } = await callback(`error=${encodeURIComponent('"><script>1</script>')}&state=${encodeURIComponent('"><b>')}`);
  assert.ok(!page.includes("<script>") && !page.includes("<b>"));
});

test("Gitee 的刷新和错误", async (t) => {
  t.mock.method(console, "error", () => {});
  const { seen, send } = platform({ access_token: "a2", refresh_token: "r2" });
  assert.equal((await handle(post("/gitee/refresh", { refresh_token: "r" }), env, send)).status, 200);
  assert.deepEqual(seen[0][1], { client_id: "gid", client_secret: "码云密钥", grant_type: "refresh_token", refresh_token: "r" });
  const status = async (error) => (await handle(post("/gitee/refresh", { refresh_token: "r" }), env, platform({ error }).send)).status;
  assert.equal(await status("invalid_grant"), 400);
  assert.equal(await status("invalid_grant_validate_token"), 400);
  assert.equal(await status("invalid_client"), 502);
});

test("只配置一个平台时，另一个报没有配置", async () => {
  const only = { GITEE_CLIENT_ID: "gid", GITEE_CLIENT_SECRET: "x" };
  assert.equal((await handle(post("/github/refresh", { refresh_token: "r" }), only)).status, 500);
  assert.equal((await handle(new Request("https://auth.test/gitee/callback?code=1"), only)).status, 200);
  assert.equal((await handle(new Request("https://auth.test/gitee/callback?code=1"), {})).status, 500);
  for (const path of ["/github/callback", "/constructor/token", "/gitee", "/gitee/token/x", "/"])
    assert.equal((await handle(new Request(`https://auth.test${path}`), env)).status, 404);
});
