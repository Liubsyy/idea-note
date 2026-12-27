# 登录服务

手机上“用 GitHub 登录”“用 Gitee 登录”时，用应用密钥向平台换取和刷新令牌。密钥不能放进手机应用，所以单独放在这里。
它不保存、不记录令牌，也接触不到仓库内容。没有第三方依赖。

**只用 GitHub 时不需要这个服务**，看下面的「只用 GitHub」。用 Gitee，或者想在 GitHub 上同意后自动跳回应用，才要部署。

两个平台可以只配一个，没配的不会出现在手机上。注册 Gitee 应用要填服务的地址，还不知道时先随便填一个网址，部署后再改。

## 只用 GitHub，不部署服务

用的是 GitHub 的设备授权：应用显示一个验证码，点按钮复制并打开浏览器，在 GitHub 网页上粘贴、同意，再切回应用。登录和续期都不需要应用密钥。

1. 按下面第 1 步注册 GitHub 应用，另外勾选 **Enable Device Flow**。Callback URL 可以不填，也不用生成密钥。
2. 编辑 `mobile/src-tauri/login.json`，`service` 留空。没有这个文件时，把同目录的 `login.example.json` 复制一份：

```json
{
  "service": "",
  "github": { "clientId": "Client ID", "app": "应用的网址名" },
  "gitee": { "clientId": "" }
}
```

3. 重新打包安装。

如果为了 Gitee 部署了服务，但 GitHub 仍想用验证码登录，在 `github` 里加上 `"device": true`。

## 1. 注册 GitHub 应用

打开 [新建 GitHub App](https://github.com/settings/apps/new)（不是 OAuth App），填写：

| 项目 | 填什么 |
| --- | --- |
| GitHub App name | 自己起，不能和别人重名 |
| Homepage URL | 任意网址，比如项目主页 |
| Callback URL | `com.liubs.ideanote.mobile://login/github` |
| Expire user authorization tokens | 保持勾选 |
| Request user authorization (OAuth) during installation | 不勾 |
| Webhook → Active | 取消勾选 |
| Repository permissions → Contents | Read and write |
| Repository permissions → Repository creation | Read and write，用来在手机上新建私有仓库，不需要可以不给 |
| Where can this GitHub App be installed? | 只给自己用选 Only on this account，给别人用选 Any account |

如果仓库里有 `.github/workflows/` 文件，而且要在手机上改它们，再加上 Workflows 的 Read and write。

建好后记下 **Client ID**，点 Generate a new client secret 生成 **密钥**（只显示一次），
再看一眼应用页面的地址：`github.com/apps/` 后面那一段是应用的网址名。

## 2. 注册 Gitee 应用

在 Gitee 的 设置 → 第三方应用 里 [创建应用](https://gitee.com/oauth/applications/new)，填写：

| 项目 | 填什么 |
| --- | --- |
| 应用名称、应用主页 | 自己起，任意网址 |
| 应用回调地址 | `https://登录服务的地址/gitee/callback`，要和 `login.json` 里的 `service` 对得上 |
| 权限 | 只勾 `user_info` 和 `projects` |

建好后记下 **Client ID** 和 **Client Secret**。

和 GitHub 有两点不同：

- Gitee 不能只授权一个仓库。用户同意后，令牌能读写这个账号的全部仓库。
- Gitee 没有 PKCE 校验，所以先回到登录服务，把授权码加密后再打开应用，别的应用截到也换不了令牌。

## 3. 部署

只配一个平台时，另一个平台的两项不用填。

### Cloudflare Workers

```bash
cd mobile/auth-service
npx wrangler@4 login
npx wrangler@4 secret put GITHUB_CLIENT_ID
npx wrangler@4 secret put GITHUB_CLIENT_SECRET
npx wrangler@4 secret put GITEE_CLIENT_ID
npx wrangler@4 secret put GITEE_CLIENT_SECRET
npm run deploy
```

部署完会显示服务地址，形如 `https://idea-note-auth.<你的子域>.workers.dev`。
这个域名在国内网络下可能打不开，登录和续期都会受影响；主要用 Gitee 时，建议绑定自己的域名，或用下面的方式放在国内的服务器上。

### Docker 或 Node

```bash
cd mobile/auth-service
docker build -t idea-note-auth .
docker run -d --restart unless-stopped -p 127.0.0.1:8788:8788 -e GITHUB_CLIENT_ID -e GITHUB_CLIENT_SECRET -e GITEE_CLIENT_ID -e GITEE_CLIENT_SECRET idea-note-auth
```

先在终端里设好这些环境变量。不用 Docker 时直接运行 `npm start`，需要 Node 22 以上。
服务只接受本机访问，前面要用 Nginx、Caddy 等加一层 HTTPS；应用也只连 HTTPS 地址。

## 4. 填进应用

编辑 `mobile/src-tauri/login.json`。这个文件不提交到仓库，换电脑后要重新填；没有时把同目录的 `login.example.json` 复制一份：

```json
{
  "service": "https://idea-note-auth.example.workers.dev",
  "github": { "clientId": "Client ID", "app": "应用的网址名" },
  "gitee": { "clientId": "Client ID" }
}
```

重新打包安装后，“克隆笔记本”里就会出现填好的平台。一个都没填时，直接手填地址和令牌。

## 接口

| 地址 | 内容 | 返回 |
| --- | --- | --- |
| `POST /github/token`、`POST /gitee/token` | `code`、`code_verifier`、`redirect_uri` | `access_token`、`refresh_token`、`expires_in` |
| `POST /github/refresh`、`POST /gitee/refresh` | `refresh_token` | 同上 |
| `GET /gitee/callback` | Gitee 带回的 `code`、`state` | 打开手机应用的网页 |

400 表示授权已经失效，要重新登录；5xx 是服务配置或网络的问题，日志里有平台返回的错误代号。

应用标识改了的话，用环境变量 `APP_SCHEME` 告诉登录服务，否则 Gitee 登录后打不开应用。

`npm test` 运行测试。
