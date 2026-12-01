# magpie-codefree-space 插件设计文档

> 版本：v0.1（设计稿，未实现）
> 参考实现：本仓库 `magpie-codefree-o`（`opencode.mjs` / `runtime.mjs`）
> 目标宿主：magpie（插件接口同 [magpie 插件文档](https://usemagpie.ai/docs/plugins)、[magpie-community/plugins](https://github.com/magpie-community/plugins)）

---

## 1. 背景与目标

本机已安装 **CodeFree Space**（`D:\app\Srdcloud CodeFree\CodeFreeSpace.exe`，研发云 SRDCloud 的 VSCode 系桌面 IDE，以下简称 Space）。Space 登录研发云账号后，可使用其内置模型（GLM-5.3、DeepSeek-V4.1-Flash-1017、Qwen3.8-27B、TeleXing4.0-29B-A4B 等）。

本插件将 Space 背后的研发云模型路由到 magpie，使其他客户端能像使用 `magpie-codefree-o` 一样，在 magpie 模型列表中看到并调用这些模型：

```text
codefree-space/GLM-5.3
codefree-space/DeepSeek-V4.1-Flash-1017
codefree-space/Qwen3.8-27B
...
```

**与 codefree-o 插件的区别**：codefree-o 复用 CodeFree-O CLI 的登录文件（AES-256-GCM 加密的 `codefree.json`）；Space 不是 CLI，其登录态存放在 VSCode 风格的 SQLite 数据库中，且登录/刷新逻辑内嵌在 `srdcloud-authentication` 扩展里。

**核心目标**：

1. **登录集成到插件**：插件既可"读取本机 Space 已有登录态"，也支持**插件内直接发起 OAuth 登录**（打开浏览器 → 手动粘贴回调 URI），此后无需再打开 Space 软件即可用模型。
2. 自动刷新 `cfToken`，必要时写回 Space 的存储（保持 Space 下次打开仍可用），并处理与 Space 进程的并发冲突。
3. 零额外依赖、不启动常驻代理服务，沿用本仓库 opencode 适配器结构。

---

## 2. 本机调研结论（实证依据）

以下信息均来自本机实测读取（2026-11-30，Windows 11，Space 安装于 `D:\app\Srdcloud CodeFree`）：

### 2.1 凭证与配置存储

Space 的用户数据目录为 `%APPDATA%\CodeFree`（Electron userData）。登录态与用户配置存放在 VSCode 全局存储：

```text
%APPDATA%\CodeFree\User\globalStorage\state.vscdb     # SQLite
```

`ItemTable` 表中的关键条目（值为明文 JSON，非 OS 密钥库）：

| key | 内容 |
|---|---|
| `srdcloud.codefree-ide` | `srd-copilot.updateUserCache`：`userId`、`userAccount`、`userEmail`、`apiKey`、`cfToken`、`cfTokenExpiresAt`、`refreshToken`、`refreshTokenExpiresAt`、`appId`（即 OAuth `client_id` / `X-Cf-AppId`，随 Space 分发，本机实测值略）、`signingSecret`、`baseURL`（`https://www.srdcloud.cn`） |
| `srdcloud.srdcloud-chat-agent` | `srdcloud.user.info`（含 `cfToken`、`appId`、`signingSecret`）、`srdcloud.project.info`、`srdcloud.model.list`（内置模型清单，`accessMode: LEGACY`） |
| `secret://{...}` | Electron safeStorage（DPAPI）加密的 Buffer，插件**不读取** |

即：**Space 把刷新令牌、appId、signingSecret 全部明文存于 `state.vscdb`**，插件无需解密任何内容即可复用登录态。

### 2.2 认证协议（来自 `extensions/srdcloud-authentication/dist/extension.js`）

**OAuth 登录**（PKCE + 授权码）：

- 授权页：`GET {baseURL}/login/oauth/authorize?client_id=...&redirect_uri={host}/login/oauth-srdcloud-redirect&state=<base64>&code_challenge=<S256(verifier)>&code_challenge_method=S256`，浏览器打开；
- 浏览器完成登录后回调 `codefree-ide://.../did-authenticate?code=...`；
- 换令牌：`GET/POST {baseURL}/login/oauth/access_token`，`grant_type=authorization_code`，`code`、`redirect_uri`、`code_verifier`；
- Space 自身提供 `loginWithManualCallbackUri`：弹出输入框让用户**手动粘贴回调 URI** —— 本插件的内置登录直接复用这条路径，无需注册自定义 URL Scheme。

**令牌刷新**：

```text
POST {baseURL}/login/oauth/access_token
Content-Type: application/x-www-form-urlencoded

client_id={appId}&client_secret={OAUTH2_CLIENT_SECRET}
&grant_type=refresh_x_cf_token
&x_cf_refresh_token={refreshToken}
```

响应含新的 `cfToken`（`x_cf_token_expires_in`）与可能轮换的刷新令牌（`x_cf_refresh_token`）。`client_id`/`signingSecret` 在 Space 主进程从加密文件 `.srd.encrypt` 注入环境变量 `OAUTH2_CLIENT_ID` / `SIGNING_SECRET`；登录后它们已随用户缓存写入 `state.vscdb`，插件直接取用。

**请求签名**（`authUtil` `ze()`/`El()`）：

```text
X-Cf-AppId     = appId
X-Cf-Timestamp = Math.floor(Date.now()/1000)
X-Cf-Nonce     = "remote-cf-token-hmac-manual-" + Date.now() + "-" + uuid
X-Cf-Signature = base64( HMAC-SHA256(
                    key  = base64decode(signingSecret),
                    msg  = `${METHOD}\n${appId}\n${timestamp}\n${nonce}`
                  ) )
X-Cf-Token     = cfToken
```

**业务接口**（来自 `extensions/srdcloud-chat-agent/dist/extension.js`）：

| 用途 | 路径 |
|---|---|
| 对话（SSE 流式） | `POST {baseURL}/api/acbackend/codechat/v1/chat/completions`（chunk 类型 `chat.completion.chunk`） |
| 模型目录 | `GET {baseURL}/api/aebackend/modelmanager/v1/assistant/models`（另有 `/api/acbackend/modelmgr/v1/clients/...` 客户端级目录） |
| 配额 | `GET/POST {baseURL}/api/aebackend/quota/v1/me` |
| 用户信息 | `/api/usercenterbackend/users/v1/get-user-front`、`/api/usercenterbackend/user` |

---

## 3. 插件总体结构

沿用本仓库 opencode 适配器布局，新增 `space.mjs` / `space-runtime.mjs`（或独立仓库 `magpie-codefree-space`，结构相同）：

```text
magpie-codefree-space/
├── package.json          # name: "opencode-codefree-space-auth"
├── space.mjs             # 插件入口（auth 方法、provider、models）
├── space-runtime.mjs     # 运行时：读库、刷新、签名、SSE 转发
├── scripts/
│   ├── smoke.mjs         # 实测刷新 + 模型目录（+--chat 流式最小调用）
│   └── magpie-smoke.mjs  # 独立配置目录安装/登录/网关调用验证
└── test/                 # node --test 模拟测试，不读真实 state.vscdb
```

`package.json` 的 `magpie` 字段与 codefree-o 保持一致风格（`name: "CodeFree-Space"`、`maxConcurrency: 4`、双语 summary）。

---

## 4. 登录设计（核心差异点）

`auth.methods` 提供两种方式，用户在 magpie 登录界面选择：

### 方法 A：读取本机 Space 登录态（默认，推荐）

1. 以只读方式打开 `%APPDATA%\CodeFree\User\globalStorage\state.vscdb`，读 key `srdcloud.codefree-ide` 下的 `srd-copilot.updateUserCache`；
2. 校验 `refreshToken` 未过期（`refreshTokenExpiresAt`）且字段齐全（`appId`、`signingSecret`、`baseURL`）；
3. magpie 保存的 key **仅含** `{ source: "space-vscdb", userId, appId }` —— 不含任何令牌；
4. 后续每次运行时按 key 重新读库取令牌（支持 Space 内重新登录后自动跟随）。

### 方法 B：插件内 OAuth 登录（不依赖 Space 软件在线）

1. 生成 PKCE `code_verifier` / `S256` challenge 与 base64 `state`；
2. `openExternal` 打开 `{baseURL}/login/oauth/authorize?...`（`client_id`、`signingSecret` 取自 Space 的 `state.vscdb` 或 `MAGPIE_CF_SPACE_*` 环境变量覆盖）；
3. instructions 引导用户把浏览器跳转后完整的 `codefree-ide://.../did-authenticate?code=...` URI 粘贴进输入框（Space 原生 `loginWithManualCallbackUri` 同款交互，规避自定义协议注册问题）；
4. 插件用 `code` + `code_verifier` 调 `/login/oauth/access_token` 换取 `cfToken` / `refreshToken`；
5. magpie 保存 key `{ source: "plugin-oauth", userId, appId }`，令牌加密存于插件自己的凭证文件（路径 `%USERPROFILE%\.magpie\codefree-space-auth.json`，权限限当前用户）。

> 登录成功后用户即可关闭 Space 软件乃至卸载日常使用习惯，模型调用完全由插件承载。

### 刷新与写回策略

- 运行时判断 `cfTokenExpiresAt`，临期（提前 120s）或收到 401 时执行刷新；并发请求合并为单次刷新（Promise 去重），401 后最多重试一次；
- **方法 A**：刷新成功后把新的 `cfToken`/`refreshToken`/过期时间**原子写回** `state.vscdb` 对应 JSON 字段（先备份行 → 事务更新），保证 Space 下次打开拿到有效令牌；Space 正在运行时其 `CfTokenManager` 也会刷新，采用与 codefree-o 相同的锁文件协调（`state.vscdb.magpie.lock`），并在 401 时重读快照、检测到"对端已刷新"则直接采用对端令牌；Space 与插件恰好同时刷新仍可能冲突，文档中如实声明（先退出 Space 重登再连插件）；
- **方法 B**：只写插件自己的凭证文件，不触碰 `state.vscdb`；
- 拒绝 `refreshToken` 过期后的静默降级：提示用户重新执行登录。

---

## 5. Provider 与模型路由

- provider id：`codefree-space`；`api: baseURL`（`https://www.srdcloud.cn`，生产站；dev/test 站点支持同 codefree-o 的站点白名单机制，拒绝向其他站点发送凭据、拒绝 HTTP 重定向）；
- `provider.models()`：调用 `/api/aebackend/modelmanager/v1/assistant/models` 拉取**实时目录**（思考/多模态能力按目录字段映射），失败时降级展示 `state.vscdb` 中 `srdcloud.model.list` 快照并明确标注来源，绝不虚构模型；
- 对话请求：`fetch` 拦截器改造为 `POST /api/acbackend/codechat/v1/chat/completions`，附加第 2.2 节全套 `X-Cf-*` 签名头 + `X-Cf-Token`，SSE 流式透传（`chat.completion.chunk`），工具调用与工具结果消息透传；Responses/Anthropic 等客户端协议由 magpie 转换；
- 配额：可选暴露 `/api/aebackend/quota/v1/me` 查询（第一期不做签到/领取，仅只读展示）；
- 计费如实：消耗研发云账号真实额度，不伪造免费价格。

---

## 6. 安全与合规边界

1. magpie 侧不保存任何令牌（方法 A）；方法 B 的令牌文件为插件私有，权限收紧；
2. `state.vscdb` 写回仅限刷新后的令牌字段，写前备份、事务化、失败回滚；不自动删除来源不明的锁文件、不因鉴权失败删除 Space 存储；
3. `secret://`（DPAPI）条目与 Local Storage / Cookie 一律不读；
4. 上游协议常量（路径、签名算法）来自已安装 Space 的公共扩展代码，不含用户凭据；上游协议变更需更新插件（`MAGPIE_CF_SPACE_VERSION` 可覆盖 `clientVersion`）；
5. 仅验证 Windows 11；其他系统未验证。与研发云、CodeFree Space、magpie 无官方关联。

---

## 7. 测试与验证计划

```powershell
node --test                      # 模拟测试：签名、刷新重试/合并、写回 JSON 合并、SSE 解析
node scripts/smoke.mjs           # 实际刷新登录态 + 拉取模型目录（Space 已登录）
node scripts/smoke.mjs --chat    # 最小流式调用，消耗少量额度
node scripts/magpie-smoke.mjs    # 临时 magpie 配置目录安装/登录/网关转发验证
```

验收标准（对照 codefree-o 的 2026-11-11 验证口径）：

- [ ] 方法 A 在 Space 已登录、Space 未运行两种状态下均可连接并列表模型；
- [ ] 方法 B 全程不启动 Space 完成登录 + 流式对话 + 工具调用回传；
- [ ] 刷新后 Space 能正常使用新令牌（写回验证）；Space 刷新后插件 401 自愈；
- [ ] 社区 `scripts/check.mjs` 插件结构检查通过；不在用户日常 magpie 中安装验证。

---

## 8. 里程碑

| 阶段 | 内容 |
|---|---|
| M1 | `space-runtime.mjs`：读库、签名头、刷新（内存态）、模型目录、SSE 转发 + 模拟测试 |
| M2 | 方法 A 登录 + 写回与锁协调 + smoke 脚本 |
| M3 | 方法 B 插件内 OAuth（PKCE + 手动粘贴回调）+ 私有凭证文件 |
| M4 | magpie 集成验证、README、社区结构检查、发布 |

---

## 附：与 codefree-o 插件的差异速查

| 维度 | magpie-codefree-o | magpie-codefree-space |
|---|---|---|
| 登录态来源 | CLI 登录文件（AES-256-GCM 加密） | `state.vscdb` 明文 JSON（SQLite） |
| 刷新凭据 | `encryptedRefreshCfToken` | `refreshToken`（`grant_type=refresh_x_cf_token`） |
| 请求头 | CLI 协议头 | `X-Cf-*` HMAC-SHA256 签名头 |
| 写回目标 | `codefree.json` | `state.vscdb` ItemTable |
| 内置登录 | 无（依赖 CLI 登录） | 有（方法 B，浏览器 OAuth + 手动回调粘贴） |
| 模型目录 | CLI 目录接口 | `/api/aebackend/modelmanager/v1/assistant/models` |

---

## 9. 实现记录（v0.1.0，2026-11-30）

本仓库为该设计文档的实现。与设计稿的差异与落地细节：

### 文件结构

```text
magpie-codefree-space/
├── package.json        # name: "opencode-codefree-space-auth"；magpie.name: "CodeFree-Space"；maxConcurrency: 4
├── opencode.mjs        # 插件入口（auth 方法、loader、provider、models）
├── opencode2.mjs       # OpenCode 2.x 通用适配器（与 codefree-o 同源）
├── runtime.mjs         # 运行时：读库、刷新、签名、写回、模型目录、SSE 转发
├── sqlite-readonly.mjs # 零依赖只读 SQLite 解析器（rollback journal，无 WAL）
├── scripts/smoke.mjs   # 实测刷新 + 模型目录（--chat 流式最小调用）
├── scripts/login.mjs   # 方法 B：PKCE 独立登录
├── scripts/magpie-smoke.mjs # 临时配置目录的 e2e 验证
└── test/runtime.test.mjs    # node --test，11 项模拟测试
```

### 登录与凭据

- 方法 A 的 magpie key 为本地引用 `codefree-space-local:` + base64url JSON `{source:"space", path, userId}`，不含任何令牌；`source:"file"` 对应方法 B。
- 方法 B 的登录文件为 `%USERPROFILE%\.codefree-space\auth.json`（`MAGPIE_CODEFREE_SPACE_AUTH_FILE` 可覆盖），刷新后原子写回。
- `state.vscdb` 写回：以 `node:sqlite`（不可用时回退纯 JS + sidecar 文件）执行 `BEGIN IMMEDIATE` 事务更新 `srdcloud.codefree-ide` 与 `srdcloud.srdcloud-chat-agent` 两个 key；磁盘刷新令牌不属于已知集合（Space 侧自行轮换）时跳过写回。
- 写回失败或数据库只读时，落 sidecar `<db>.magpie-space.json`，下次读取时优先合并。

### 协议实测

- 刷新：`POST {base}/login/oauth/access_token`，`grant_type=refresh_x_cf_token`，字段 `x_cf_token`/`x_cf_refresh_token`/`x_cf_token_expires_in`/`x_cf_refresh_token_expires_in`（兼容 `access_token` 系列字段）。
- 对话：`POST /api/acbackend/codechat/v1/completions`，SSE 中 `reasoning_content` 与 `content` 交错透传。
- 模型目录：优先 Space 同款客户端级 `GET /api/acbackend/modelmgr/v1/clients/codefree-ide/versions/{clientVersion}`（完整 5 个模型），其次 `GET /api/aebackend/modelmanager/v1/assistant/models`（旧接口，仅 Auto 与 Qwen3.8-27B），最后回退 `state.vscdb` 中 `srdcloud.model.list` 快照；`visible:false`、`policyState:"disabled"` 等 Space 自身也隐藏的条目会被过滤。
- 签名头与设计稿一致；`signingSecret` 与 `appId` 优先来自登录态，其次 `resources\app\extensions\srdcloud-authentication\.srd.encrypt`（AES-256-GCM，密钥为 product.json `bistro`）解密出的 dotenv。

### 验证状态

- [x] 11 项模拟测试全部通过（含真实 `state.vscdb` 布局 fixture、溢出页链、`minLocal` 回退分支、写回与 sidecar 路径、401/429、SSE 透传）。
- [x] 实测刷新登录态并获取在线模型目录（Windows 11，Space 1.127.0 / artifactVersion 1.5.1）。
- [ ] 方法 B 全流程、`--chat` 流式与工具调用、magpie 集成验证未在本机执行（避免消耗额度与污染日常配置）。

### 已知边界

- 上游返回 401 时先重读磁盘登录态、再刷新、最多重试一次；429 等错误保持原状态码。
- Space 与插件恰好同时刷新仍可能冲突，README 已如实声明（先退出 Space 重新登录再连插件）。
- 仅验证 Windows 11；非官方插件，与研发云、CodeFree Space、magpie 无官方关联。

### 上游 400 的成因与内容块归一化（2026-12-01 排查）

线上反馈“路由刚开始能用，过一会儿就 400 `Bad Request`”。用本机 magpie 的 `~/.config/magpie/usage.jsonl` 定位：该 provider 82 次调用中 79 次成功全部不含图片，3 次失败全部含图片（2.37MB / 2.37MB / 0.70MB），上游响应体固定 13 字节纯文本 `Bad Request\n\n`。对真实上游做对照实验后确认，`/api/acbackend/codechat/v1/completions` 的绑定规则非常窄：

| 请求形态 | 上游结果 |
|---|---|
| `{type:"text"}` + `{type:"image_url", image_url:{url:"data:..."}}` | 200（图片 2.3MB 也 200，与体积无关） |
| `{type:"image", source:{type:"base64",...}}`（Anthropic 方言） | 400 `Bad Request` |
| `{type:"input_image", image_url:"data:..."}`（Responses 方言） | 400 `Bad Request` |
| `{type:"input_text"}` / `{type:"file"}` / `{type:"video_url"}` | 400 `Bad Request` |
| `image_url` 为裸 base64（无 `data:` 前缀） | 400 `Bad Request` |
| 图片发给 GLM-5.3 / Auto（纯文本模型） | 400 `Bad Request` |
| `max_tokens` 超模型上限 | 400，但带 Go 校验 JSON（`lteMaxTokens`） |

即：**400 的纯文本 `Bad Request` 只表示“内容块无法绑定”**，与 token、签名、会话无关；而“先用一阵子突然 400”对应的是对话里第一次出现图片/截图。`assistant` 的 `reasoning_content`、`content:null` + `tool_calls`、`developer` 角色、`stream_options` 等额外字段均被上游容忍，不是原因。

因此 `runtime.mjs` 在转发前做内容块归一化（`normalizeMessages`）：

- `text` / `input_text` / `output_text` → `text`；
- `image_url` / `image` / `input_image`，以及旧式 `message.images[]` → `image_url` 对象；URL 依次取自 `image_url`（字符串或对象）、`source.url`、`source.data`（配 `media_type` 拼 `data:`）、`data`；
- 裸 base64 按魔数（PNG/JPEG/GIF/WebP/BMP）补 `data:` 前缀，因为上游只认 data URL；
- `file` / `input_file` / `input_audio` / `video_url` 等上游不支持的块被丢弃并计数（`content` 变成空字符串，`content:null` 的 tool_call 消息保持 `null`）；
- 400 且响应体是纯文本时，用 OpenAI 错误结构重写为可读原因（模型不支持图片 / 已丢弃 N 个内容块 / 请检查请求体），原始状态码不变。

验证：15 项模拟测试（新增归一化与 400 解释两项）+ 真实上游回归，上述五种此前 400 的形态现均 200；纯文本模型收图片时仍 400，但提示改为“模型 GLM-5.3 不接受图片内容，请改用多模态模型”。

### 第二次排查：模型名落在纯文本条目上（2026-12-01 上午）

归一化上线后重启 magpie，dsh 仍然 400（`up_parts.images ≈ 697 KB`）。逐个排除后定位到**模型名**：Space 目录里同一模型有两条记录，只有带 `-TokenPlan` 的那条接受图片。

| 请求里的 model | 文本 | 图片 |
|---|---|---|
| `DeepSeek-V4.1-Flash-1017` | 200 | 400 |
| `DeepSeek-V4.1-Flash-1017-TokenPlan` | 200 | 200 |
| `Qwen3.8-27B` | 200 | 400 |
| `Qwen3.8-27B-TokenPlan` | 200 | 200 |

magpie 转发给插件的是**显示名**（`displayName`，不带 `-TokenPlan`），纯文本对话两种名字都能过，所以只有图片会失败——这就是“纯文本一直好用、一贴截图就 400”的根因。修复：`models()` 时建立 `displayName/modelName → modelName` 的别名表，`chat()` 先把请求里的模型名归一化到目录中的 `modelName`，并优先选择 `attachment: true` 的同名前缀条目（`Qwen3.8-27B` → `Qwen3.8-27B-TokenPlan`）；`modelName` 请求头同步使用归一化后的名字。

另外补了两处健壮性：

- data URL 重建：带换行/空白的 base64 会被修复（上游对空白直接 400），SVG 与百分号编码负载丢弃并计数；
- 400 诊断：把请求结构（角色、内容块类型、图片 URL 前缀/长度/是否含空白/mime，不含图片字节）写入 `~/.codefree-space/last-reject.json`，错误信息带上路径，`explainRejection` 也改为按目录能力区分“模型不支持图片”与“图片负载不被接受”。

关于 Space 自带的看图链路：`read_image` 工具把本地图片上传到 `ai-annex/` 存储，再交给 MCP 视觉工具 `image_parse` / `image_to_dsl`，返回文本结果。它是 Space agent 的工具链而非模型接口，magpie 转发的是对话请求，插件不接入；对话接口对 `-TokenPlan` 模型本身支持图片（四象限图实测能正确回答象限颜色），无需绕道。

验证：17 项模拟测试通过；真实上游四象限图回归，`DeepSeek-V4.1-Flash-1017`、`Qwen3.8-27B` 经归一化后均 200 且答对“红色”，GLM-5.3 / Auto 仍 400 但提示准确。

