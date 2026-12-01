# CodeFree Space provider for magpie

非官方插件，复用**本机已经登录的 CodeFree Space（研发云 IDE）账号**，让 magpie 将其模型提供给其他客户端。插件通过逆向 Space 的鉴权与聊天协议，直接读取 Space 落盘的登录态，无需重复打开 Space 登录。参考 [magpie 插件接口](https://usemagpie.ai/docs/plugins) 与 OpenCode 1.x/2.x 插件结构。

协议适配基于 Windows 版 CodeFree Space `1.127.0`（`D:\app\Srdcloud CodeFree\CodeFreeSpace.exe` 一侧的 `resources\app` 产物）。没有依赖其他 npm 包，不启动额外代理服务。

## 安装

先安装并打开 CodeFree Space，用自己的研发云账号完成一次登录。插件需要读取当前用户本机的 Space 全局状态库，不附带账号或额度。

如果终端中可以直接运行 `magpie`，执行：

```powershell
magpie plugin add github:CenturySee/magpie-codefree-space
magpie plugin login codefree-space
magpie plugin
```

Windows 默认安装目录下也可以这样调用：

```powershell
$magpieBin = "$env:LOCALAPPDATA\Programs\magpie\magpie.com"
& $magpieBin plugin add github:CenturySee/magpie-codefree-space
& $magpieBin plugin login codefree-space
& $magpieBin plugin
```

也可以在 magpie 插件页面的“添加插件”中输入 `github:CenturySee/magpie-codefree-space`，再选择“读取本机 CodeFree Space 登录态”。若终端提示选择登录方式，选择该项即可。初次安装后如插件加载或目录未刷新，重启 magpie。

从 GitHub 下载 ZIP 的用户，需先解压，再添加包含 `package.json` 的文件夹，例如 `magpie plugin add ./magpie-codefree-space-main`。本地目录会被原样加载，安装后请保留该目录。

仓库：[CenturySee/magpie-codefree-space](https://github.com/CenturySee/magpie-codefree-space)。当前通过 GitHub 分发，尚未发布 npm 包。仅验证过 Windows 11；其他系统尚未验证。

## 登录方式

### 方式 A（默认）：读取 Space 的 `state.vscdb`

Space 登录后把用户缓存写入 VSCode 风格的 SQLite 状态库：

```text
%APPDATA%\CodeFree\User\globalStorage\state.vscdb
```

插件用内置的零依赖只读解析器读取 `ItemTable` 中的 `srdcloud.codefree-ide`（用户缓存：`cfToken`、`refreshToken`、`X-Cf-AppId` 等）与 `srdcloud.srdcloud-chat-agent`（服务端信息与模型快照），按 Space 原有的 `refresh_x_cf_token` 流程自动刷新。令牌轮换后会原样写回该库（加锁 `state.vscdb.magpie.lock`，`BEGIN IMMEDIATE` 事务）；若磁盘上的刷新令牌已不在已知集合（Space 自行重新登录/刷新），插件放弃写回，以 Space 的状态为准。

### 方式 B：独立登录（不依赖 Space 进程）

不想保持 Space 登录态时，可用 PKCE 独立登录，写入：

```text
%USERPROFILE%\.codefree-space\auth.json
```

```powershell
node scripts/login.mjs
```

脚本会打开浏览器完成研发云授权，成功后写入上述文件；插件连接时优先读取它。

可用环境变量：`MAGPIE_CODEFREE_SPACE_DB`（指定 `state.vscdb` 路径）、`MAGPIE_CODEFREE_SPACE_AUTH_FILE`（指定登录文件）、`MAGPIE_CODEFREE_SPACE_APP`（指定 Space 安装根目录）、`MAGPIE_CODEFREE_SPACE_VERSION`（覆盖 clientVersion，默认 `1.127.0`）、`MAGPIE_CODEFREE_SPACE_SUB_SERVICE`（覆盖 subService，默认 `codefree-ide-agent-external`）。

## 凭据安全

magpie 保存的 key 仅包含**本地引用**（来源、文件路径与账号 ID），不包含访问令牌或刷新令牌。访问令牌仅缓存在插件进程内，不落盘。刷新令牌始终留在 Space 自己的存储或 `auth.json` 中，插件按原格式写回。签名密钥（`signingSecret`）只从 Space 本地加密配置（`.srd.encrypt`，AES-256-GCM）或登录文件读取，不写入任何其他位置。所有对 `srdcloud.cn` 以外站点的请求都会被拒绝。

## 支持范围

- 动态模型目录（`/api/aebackend/modelmanager/v1/assistant/models`），失败时回退到 `state.vscdb` 中的模型快照。
- OpenAI Chat Completions、流式 SSE、工具调用与工具结果消息透传。
- **内容块归一化**：Space 的对话接口只接受 `text` 与 `image_url` 两种内容块，且图片必须是 `data:` URL。插件会把客户端/ magpie 传来的其他方言（`input_text`、`image`/`input_image` 配 `source`、裸 base64、`file` 等附件）改写为该接口认可的形式，无法转换的附件会被丢弃并计数，因此不同客户端协议下都不会因内容块形态被拒。
- 自动刷新、并发去重、令牌过期提前 120 秒刷新；401 后最多重试一次；429 等上游错误保持原状态码。
- 从目录映射模型的思考、图片能力；具体可用性仍由上游决定。纯文本模型（如 GLM-5.3、Auto）收到图片时上游会拒绝，插件会把这条 400 翻译成“该模型不接受图片内容”的明确提示。
- 仅官方生产、dev、test 站点；拒绝向其他站点发送凭据，拒绝 HTTP 重定向。
- 不实现独立网页登录、SRDCLOUD 环境托管登录、额度查询或每日签到。
- 模型 API 使用 Chat Completions；Responses、Anthropic 等客户端协议由 magpie 转换。
- 不假造免费价格；实际额度和计费沿用研发云账号，调用会消耗账号额度。

## 模型列表

连接成功后，模型以 `codefree-space/<modelName>` 出现在 magpie 的模型列表中。在 magpie 的 Agents 页面为目标客户端选择模型，并启动新会话。例如（本机账号实测快照，以服务器实时目录为准）：

```text
codefree-space/Auto
codefree-space/GLM-5.3
codefree-space/Qwen3.8-27B
codefree-space/DeepSeek-V4.1-Flash-1017
codefree-space/TeleXing4.0-29B-A4B
```

目录优先取自与 Space 相同的客户端级接口 `/api/acbackend/modelmgr/v1/clients/codefree-ide/versions/{版本}`（返回完整清单）；该接口不可用时才回退 `/api/aebackend/modelmanager/v1/assistant/models`（清单较少，仅含 Auto 与 Qwen3.8-27B），最后回退到 `state.vscdb` 中的模型快照。`visible: false`、`policyState: "disabled"` 等 Space 自身也会隐藏的条目不会出现在列表中。

其他客户端也可以连接 magpie 的 `http://127.0.0.1:3425/v1`，使用上述模型 ID。网关认证按 magpie 的设置配置。

## 常见问题

### 400 Bad Request（`Bad Request` 纯文本，无 JSON 细节）

Space 的 `/api/acbackend/codechat/v1/completions` 对无法绑定的请求体只回一句纯文本 `Bad Request`。实测会触发它的四种情况：

1. **模型名落在了纯文本条目上**（最常见）：Space 的目录里同一个模型有两条记录，`DeepSeek-V4.1-Flash-1017` 是纯文本，只有 `DeepSeek-V4.1-Flash-1017-TokenPlan` 才接受图片；`Qwen3.8-27B` 与 `Qwen3.8-27B-TokenPlan` 同理。客户端常用显示名（不带 `-TokenPlan`），纯文本请求两者都成功，只有带图时才炸。插件现在会按目录把请求里的模型名归一化到 `modelName`，并优先选支持图片的那条。
2. **内容块类型不对**：只接受 `text` 与 `image_url`，`input_text`、`image`、`input_image`、`file`、`video_url` 一律 400。插件会统一改写。
3. **图片地址不是干净的 data URL**：裸 base64、带换行/空白的 base64、URL 编码负载、SVG 都会被拒。插件会重建 data URL（去空白、校验 base64），无法转换的（SVG、百分号编码）丢弃并计数。
4. **把图片发给纯文本模型**：GLM-5.3、Auto 没有多模态条目，上游必定 400。插件会明确提示改用 DeepSeek-V4.1-Flash-1017 或 Qwen3.8-27B。

若仍然收到 400，插件会把该请求的结构（消息角色、内容块类型、图片 URL 前缀与长度、是否有空白、mime 等，不含图片内容本身）写入 `~/.codefree-space/last-reject.json`，错误信息里也会带上该路径，便于定位。

### 为什么不用 Space 的 `image_parse`

Space 自带的看图链路是「`read_image` 把本地图片上传到 `ai-annex/` 存储 → 调用 MCP 视觉工具 `image_parse` / `image_to_dsl`」，它返回的是**文本解析结果**，属于 Space 内部 agent 的工具，不是模型接口。magpie 转发的是对话请求，且这条链路需要复用 Space 的上传接口与 MCP 服务地址/鉴权，插件不接入它；对话接口本身对 `-TokenPlan` 模型支持图片（实测四象限图能正确回答象限颜色），足够覆盖截图分析。


## 验证

```powershell
node --test                    # 模拟测试：临时 fixture 数据库与假 fetch，不读真实登录态
node scripts/smoke.mjs         # 实际读取本机登录态：刷新令牌并获取模型目录
node scripts/smoke.mjs --chat  # 额外进行一次最小流式模型调用，消耗少量额度
node scripts/magpie-smoke.mjs  # 临时 magpie 配置目录安装、登录、启动网关并调用；使用端口 13426
```

模拟测试不读取真实登录文件。实际验证只输出模型名、HTTP 状态及短回答，不输出凭据。集成测试使用临时 magpie 配置目录，但令牌轮换仍会写回真实 `state.vscdb`（或 `auth.json`）。

2026-11-30 本机验证环境：Windows 11、CodeFree Space 1.127.0（artifactVersion 1.5.1）、Node 22.23.2。已通过 15 项模拟测试（含真实 `state.vscdb` 布局的 fixture、溢出页与写回路径），以及实际模型目录获取。验证期间未在用户日常使用的 magpie 中安装或启用此插件。

## 卸载

```powershell
magpie plugin remove codefree-space
```

卸载后 `~/.codefree-space/auth.json`（若用过方式 B）与 Space 自身数据不受影响；不再需要时可手动删除 `auth.json`。
