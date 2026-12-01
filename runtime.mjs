// Protocol observed in the user's installed CodeFree Space 1.127.0
// (D:\app\Srdcloud CodeFree) and its srdcloud-authentication /
// srdcloud-chat-agent extensions. No user credentials belong in this
// module or the package.
import { createHash, createHmac, createDecipheriv, randomBytes, randomUUID } from "node:crypto"
import { spawnSync } from "node:child_process"
import { readFile, writeFile, rename, unlink, open } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve, dirname } from "node:path"
import { sqliteLookup } from "./sqlite-readonly.mjs"

export const ID = "codefree-space"
export const BASE = "https://www.srdcloud.cn"
export const VERSION = "1.127.0"
const TOKEN_PATH = "/login/oauth/access_token"
const CHAT_PATH = "/api/acbackend/codechat/v1/completions"
export const MODELS_PATH = "/api/aebackend/modelmanager/v1/assistant/models"
// Space prefers the client-scoped catalog; the assistant-level endpoint above is
// only its fallback and returns a reduced list (no GLM-5.3 / DeepSeek / TeleXing).
export const CLIENT_MODELS_PATH = "/api/acbackend/modelmgr/v1/clients/codefree-ide/versions/"
export const clientModelsPath = (version) => CLIENT_MODELS_PATH + encodeURIComponent(version)
const SITES = new Set(["https://www.srdcloud.cn", "https://dev.srdcloud.cn", "https://test.srdcloud.cn"])
const USER_KEY = "srdcloud.codefree-ide"
const AGENT_KEY = "srdcloud.srdcloud-chat-agent"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function statePath(env = process.env, home = homedir()) {
  if (env.MAGPIE_CODEFREE_SPACE_DB) return resolve(env.MAGPIE_CODEFREE_SPACE_DB)
  const appData = env.APPDATA || join(home, "AppData", "Roaming")
  return join(appData, "CodeFree", "User", "globalStorage", "state.vscdb")
}

export function authFilePath(env = process.env, home = homedir()) {
  return resolve(env.MAGPIE_CODEFREE_SPACE_AUTH_FILE || join(home, ".codefree-space", "auth.json"))
}

export function sidecarPath(dbPath) {
  return dbPath + ".magpie-space.json"
}

// Diagnostics land next to the login file, never in the repository.
export function rejectPath(env = process.env, home = homedir()) {
  return join(dirname(authFilePath(env, home)), "last-reject.json")
}

export function validateBase(value = BASE) {
  const url = new URL(value)
  if (!SITES.has(url.origin) || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("CodeFree 上游地址不受支持；仅支持官方生产、dev、test 站点")
  }
  return url.origin
}

// X-Cf-Signature per srdcloud-authentication: HMAC-SHA256 over
// "METHOD\nappId\ntimestamp\nnonce" with the base64 signing secret as key.
export function signature(method, appId, signingSecret, timestamp = Math.floor(Date.now() / 1e3), nonce = `remote-cf-token-hmac-manual-${Date.now()}-${randomUUID()}`) {
  const text = `${method.toUpperCase()}\n${appId}\n${timestamp}\n${nonce}`
  const key = Buffer.from(String(signingSecret || ""), "base64")
  return {
    "X-Cf-AppId": appId,
    "X-Cf-Timestamp": String(timestamp),
    "X-Cf-Nonce": nonce,
    "X-Cf-Signature": createHmac("sha256", key).update(text).digest("base64"),
  }
}

// ---- Space app installation (public build artifacts, no credentials) ----

const appRootCache = new Map()

export function locateAppRoot(env = process.env) {
  if (env.MAGPIE_CODEFREE_SPACE_APP) return resolve(env.MAGPIE_CODEFREE_SPACE_APP)
  if (appRootCache.has("root")) return appRootCache.get("root")
  let root = null
  if (process.platform === "win32") {
    // The codefree:// URL protocol registered by the installer points at the
    // executable; resources\app sits next to it.
    const query = spawnSync("reg", ["query", "HKCR\\codefree\\shell\\open\\command", "/ve"], { encoding: "utf8", windowsHide: true, timeout: 10000 })
    const exe = query.status === 0 ? /(REG_SZ)\s+"([^"]+)"/.exec(query.stdout)?.[2] : null
    if (exe && /^([a-z]:\\|\\\\)/i.test(exe)) root = join(dirname(exe), "resources", "app")
  }
  appRootCache.set("root", root)
  return root
}

// .srd.encrypt is AES-256-GCM encrypted with SHA-256(product.bistro) — both
// the file and the passphrase ship with the app and are not user credentials.
export async function readSrdEncrypt(appRoot) {
  if (appRootCache.has(appRoot)) return appRootCache.get(appRoot)
  const product = JSON.parse(await readFile(join(appRoot, "product.json"), "utf8"))
  const payload = JSON.parse(await readFile(join(appRoot, "extensions", "srdcloud-authentication", ".srd.encrypt"), "utf8"))
  if (payload.version !== 1 || payload.algorithm !== "aes-256-gcm" || !payload.iv || !payload.authTag || !payload.content) {
    throw new Error("不支持的 .srd.encrypt 版本")
  }
  const passphrase = String(product.bistro ?? "").trim()
  if (!passphrase) throw new Error("product.json 缺少 bistro 构建标识")
  const key = createHash("sha256").update(passphrase, "utf8").digest()
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(payload.iv, "base64"))
  decipher.setAuthTag(Buffer.from(payload.authTag, "base64"))
  const text = Buffer.concat([decipher.update(Buffer.from(payload.content, "base64")), decipher.final()]).toString("utf8")
  const env = {}
  for (const line of text.split("\n")) {
    const match = /^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
    if (match) env[match[1]] = match[2].replace(/^["']|["']$/g, "")
  }
  const secrets = {
    clientId: env.OAUTH2_CLIENT_ID || "",
    clientSecret: env.OAUTH2_CLIENT_SECRET || "",
    signingSecret: env.SIGNING_SECRET || "",
    httpServerHost: env.HTTP_SERVER_HOST || "",
  }
  appRootCache.set(appRoot, secrets)
  return secrets
}

export async function loadSecrets(env = process.env) {
  if (env.MAGPIE_CODEFREE_SPACE_CLIENT_SECRET || env.OAUTH2_CLIENT_SECRET) {
    return { clientSecret: env.MAGPIE_CODEFREE_SPACE_CLIENT_SECRET || env.OAUTH2_CLIENT_SECRET, clientId: "", signingSecret: "", httpServerHost: "" }
  }
  const root = locateAppRoot(env)
  if (!root) return null
  try { return await readSrdEncrypt(root) } catch { return null }
}

// ---- local reference (the stored key is a file reference, never a token) ----

export function localKey(path, userId, source = "space") {
  return "codefree-space-local:" + Buffer.from(JSON.stringify({ source, path: resolve(path), userId: String(userId ?? "") })).toString("base64url")
}

export function parseLocalKey(auth) {
  try {
    if (auth?.type !== "api" || !auth.key?.startsWith("codefree-space-local:")) throw new Error()
    const value = JSON.parse(Buffer.from(auth.key.slice("codefree-space-local:".length), "base64url").toString("utf8"))
    if (!["space", "file"].includes(value.source) || typeof value.path !== "string" || !value.path) throw new Error()
    return { source: value.source, path: resolve(value.path), userId: String(value.userId ?? "") }
  } catch { throw new Error("请先连接 CodeFree Space：读取本机登录态") }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"))
}

async function writeJsonAtomic(path, value, mode = 0o600) {
  const temporary = path + ".magpie-" + randomUUID() + ".tmp"
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode, flag: "wx" })
    await rename(temporary, path)
  } finally { await unlink(temporary).catch(() => {}) }
}

async function withFileLock(path, fn) {
  // Coordinates plugin hosts. CodeFree Space itself does not honour this
  // lock; compare the on-disk state before saving and recover on 401.
  const lock = path + ".magpie.lock"
  let handle
  for (let n = 0; n < 150; n++) {
    try { handle = await open(lock, "wx", 0o600); break }
    catch (error) { if (error.code !== "EEXIST") throw error; await sleep(200) }
  }
  if (!handle) throw new Error("CodeFree Space 登录态正由其他插件进程刷新，或上次异常退出留下锁文件；请检查后重试")
  try { return await fn() }
  finally { await handle.close(); await unlink(lock).catch(() => {}) }
}

// ---- credentials ----

export async function readCredential(ref, env = process.env) {
  if (ref.source === "file") {
    let data
    try { data = await readJson(ref.path) }
    catch { throw new Error("未读到 CodeFree Space 登录文件，请重新运行 scripts/login.mjs 登录") }
    if (data.version !== 1 || !data.userId || !data.refreshToken) throw new Error("CodeFree Space 登录文件格式不受支持，请重新登录")
    if (ref.userId && String(data.userId) !== String(ref.userId)) throw new Error("CodeFree Space 本地账号已改变，请在 magpie 中重新连接该账号")
    if (!Number.isFinite(Number(data.refreshTokenExpiresAt)) || Number(data.refreshTokenExpiresAt) <= Date.now()) {
      throw new Error("CodeFree Space 登录已过期，请重新运行 scripts/login.mjs 登录")
    }
    return {
      source: "file", path: ref.path, data,
      userId: String(data.userId), base: validateBase(data.baseURL || BASE),
      appId: data.appId || "", signingSecret: data.signingSecret || "", gitUrls: "",
      cfToken: data.cfToken, cfTokenExpiresAt: Number(data.cfTokenExpiresAt),
      refresh: data.refreshToken, refreshExpiresAt: Number(data.refreshTokenExpiresAt),
      sidecarRefresh: undefined, modelSnapshot: Array.isArray(data.modelSnapshot) ? data.modelSnapshot : null,
    }
  }
  const userValue = await sqliteLookup(ref.path, "ItemTable", USER_KEY)
  if (userValue == null) throw new Error("未找到 CodeFree Space 登录态，请先在 CodeFree Space 中登录研发云账号")
  let user
  try { user = JSON.parse(userValue) } catch { throw new Error("CodeFree Space 登录态已损坏，请在 CodeFree Space 中重新登录") }
  const cache = user["srd-copilot.updateUserCache"]
  if (!cache?.userId || !cache.refreshToken) throw new Error("CodeFree Space 尚未完成登录，请先在 CodeFree Space 中登录研发云账号")
  if (ref.userId && String(cache.userId) !== String(ref.userId)) throw new Error("CodeFree Space 本地账号已改变，请在 magpie 中重新连接该账号")
  if (!Number.isFinite(Number(cache.refreshTokenExpiresAt)) || Number(cache.refreshTokenExpiresAt) <= Date.now()) {
    throw new Error("CodeFree Space 登录已过期，请打开 CodeFree Space 重新登录")
  }
  const agentValue = await sqliteLookup(ref.path, "ItemTable", AGENT_KEY).catch(() => null)
  let info = null, modelSnapshot = null
  if (agentValue != null) {
    try {
      const agent = JSON.parse(agentValue)
      info = agent["srdcloud.user.info"] || null
      modelSnapshot = Array.isArray(agent["srdcloud.model.list"]) ? agent["srdcloud.model.list"] : null
    } catch {}
  }
  // A sidecar holds tokens rotated by this plugin when the database could
  // not be written (no node:sqlite, or Space held a write lock).
  let cfToken = cache.cfToken, cfTokenExpiresAt = Number(cache.cfTokenExpiresAt)
  let refresh = cache.refreshToken, refreshExpiresAt = Number(cache.refreshTokenExpiresAt)
  let sidecarRefresh
  const sidecar = await readJson(sidecarPath(ref.path)).catch(() => null)
  if (sidecar?.refreshToken) {
    if (sidecar.refreshToken === refresh && Number(sidecar.cfTokenExpiresAt) > cfTokenExpiresAt) {
      cfToken = sidecar.cfToken
      cfTokenExpiresAt = Number(sidecar.cfTokenExpiresAt)
    } else if (sidecar.refreshToken !== refresh) {
      sidecarRefresh = sidecar.refreshToken
    }
  }
  return {
    source: "space", path: ref.path,
    userId: String(cache.userId), base: validateBase(info?.baseURL || BASE),
    appId: cache["X-Cf-AppId"] || info?.appId || "", signingSecret: info?.signingSecret || "", gitUrls: "",
    cfToken, cfTokenExpiresAt, refresh, refreshExpiresAt, sidecarRefresh, modelSnapshot,
  }
}

// ---- token refresh and write-back ----

function tokensFromResponse(cred, body, now) {
  const cfToken = body.x_cf_token || body.access_token
  if (!cfToken) throw new Error("刷新响应缺少访问令牌")
  const expiresIn = Number(body.x_cf_token_expires_in ?? body.expires_in)
  const refreshExpiresIn = Number(body.x_cf_refresh_token_expires_in ?? body.refresh_token_expires_in)
  return {
    cfToken,
    cfTokenExpiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? now() + expiresIn * 1000 : cred.cfTokenExpiresAt,
    refreshToken: body.x_cf_refresh_token || body.refresh_token || cred.refresh,
    refreshExpiresAt: Number.isFinite(refreshExpiresIn) && refreshExpiresIn > 0 ? now() + refreshExpiresIn * 1000 : cred.refreshExpiresAt,
  }
}

async function writeBackSpace(ref, cred, tokens) {
  const known = new Set([cred.refresh, cred.sidecarRefresh].filter(Boolean))
  try {
    const { DatabaseSync } = await import("node:sqlite")
    const result = await withFileLock(ref.path, async () => {
      const db = new DatabaseSync(ref.path)
      try {
        db.exec("BEGIN IMMEDIATE")
        const row = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(USER_KEY)
        if (row == null) throw new Error("登录行已不存在")
        const user = JSON.parse(row.value)
        const cache = user["srd-copilot.updateUserCache"]
        if (!cache?.refreshToken) throw new Error("登录缓存缺少刷新令牌")
        // Space re-logged-in or refreshed on its own: its state wins.
        if (!known.has(cache.refreshToken)) { db.exec("ROLLBACK"); return "disk-changed" }
        cache.cfToken = tokens.cfToken
        cache.cfTokenExpiresAt = tokens.cfTokenExpiresAt
        if (tokens.refreshToken) {
          cache.refreshToken = tokens.refreshToken
          cache.refreshTokenExpiresAt = tokens.refreshExpiresAt
        }
        db.prepare("UPDATE ItemTable SET value = ? WHERE key = ?").run(JSON.stringify(user), USER_KEY)
        const agentRow = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(AGENT_KEY)
        if (agentRow != null) {
          const agent = JSON.parse(agentRow.value)
          if (agent["srdcloud.user.info"]) {
            agent["srdcloud.user.info"].cfToken = tokens.cfToken
            if (tokens.refreshToken) agent["srdcloud.user.info"].refreshToken = tokens.refreshToken
            db.prepare("UPDATE ItemTable SET value = ? WHERE key = ?").run(JSON.stringify(agent), AGENT_KEY)
          }
        }
        db.exec("COMMIT")
        return "db"
      } catch (error) {
        try { db.exec("ROLLBACK") } catch {}
        throw error
      } finally { db.close() }
    })
    if (result === "db") {
      await unlink(sidecarPath(ref.path)).catch(() => {})
      return "db"
    }
    return "disk-changed"
  } catch {
    // No node:sqlite (Node < 22.5), or the database is busy/unwritable.
    await writeJsonAtomic(sidecarPath(ref.path), { writtenAt: Date.now(), ...tokens })
    return "sidecar"
  }
}

async function writeBackFile(ref, cred, tokens) {
  await withFileLock(ref.path, async () => {
    const data = JSON.parse(await readFile(ref.path, "utf8"))
    if (data.refreshToken !== cred.refresh) return "disk-changed"
    data.cfToken = tokens.cfToken
    data.cfTokenExpiresAt = tokens.cfTokenExpiresAt
    if (tokens.refreshToken) {
      data.refreshToken = tokens.refreshToken
      data.refreshTokenExpiresAt = tokens.refreshExpiresAt
    }
    await writeJsonAtomic(ref.path, data)
    return "db"
  })
}

// ---- runtime ----

export function createRuntime({
  fetchImpl = globalThis.fetch,
  version = process.env.MAGPIE_CODEFREE_SPACE_VERSION || VERSION,
  now = Date.now,
  secretsLoader = loadSecrets,
  env = process.env,
} = {}) {
  const cache = new Map()
  // modelName -> { image }, filled from the live catalog so a rejection can say
  // whether the model itself takes images.
  const caps = new Map()
  // display name (and modelName) -> the modelName upstream actually serves.
  // Space exposes the same model twice: `X` is text-only, `X-TokenPlan` takes
  // images, and a client asking for the display name would land on the former.
  const aliases = new Map()

  function identityHeaders(cred, method, tokens) {
    const headers = {
      codefreeClient: "codefreeide",
      clientType: "codefree-ide",
      clientVersion: version,
      userId: cred.userId,
      projectId: "0",
      gitUrls: cred.gitUrls ?? "",
      apiBase: cred.base,
      appId: cred.appId,
      "X-Codefree-Quota-Schema": "1",
      ...signature(method, cred.appId, cred.signingSecret),
    }
    if (tokens?.cfToken) headers["X-Cf-Token"] = tokens.cfToken
    return headers
  }

  async function requestRefresh(cred, refreshToken) {
    const secrets = await secretsLoader(env)
    const params = { grant_type: "refresh_x_cf_token", x_cf_refresh_token: refreshToken }
    if (cred.appId) params.client_id = cred.appId
    if (secrets?.clientSecret) params.client_secret = secrets.clientSecret
    const res = await fetchImpl(cred.base + TOKEN_PATH, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(params),
    })
    if (!res.ok) { await res.body?.cancel().catch(() => {}); return null }
    const body = await res.json().catch(() => null)
    if (!body || typeof body !== "object") return null
    return tokensFromResponse(cred, body, now)
  }

  async function token(ref, staleAccess) {
    const cacheKey = JSON.stringify(ref)
    let state = cache.get(cacheKey)
    if (!state) { state = {}; cache.set(cacheKey, state) }
    if (state.pending) return state.pending
    const cred = await readCredential(ref, env)
    if (state.pending) return state.pending
    const disk = { cfToken: cred.cfToken, cfTokenExpiresAt: cred.cfTokenExpiresAt, refreshToken: cred.refresh, refreshExpiresAt: cred.refreshExpiresAt, diskRefresh: cred.refresh }
    if (disk.cfToken && disk.cfTokenExpiresAt > now() + 120000 && disk.cfToken !== staleAccess) {
      state.tokens = disk
      return disk
    }
    state.pending = (async () => {
      for (const candidate of [cred.refresh, cred.sidecarRefresh].filter(Boolean)) {
        const tokens = await requestRefresh(cred, candidate)
        if (tokens) {
          const merged = { ...tokens, diskRefresh: tokens.refreshToken }
          if (ref.source === "space") await writeBackSpace(ref, cred, tokens)
          else await writeBackFile(ref, cred, tokens)
          state.tokens = merged
          return merged
        }
        await sleep(200)
      }
      throw new Error("CodeFree Space 令牌刷新失败，请打开 CodeFree Space 重新登录后再试")
    })()
    try { return await state.pending } finally { state.pending = undefined }
  }

  async function signedRequest(ref, path, options) {
    const cred = await readCredential(ref, env)
    let tokens = await token(ref)
    for (let attempt = 0; ; attempt++) {
      const headers = { ...identityHeaders(cred, options.method ?? "GET", tokens), ...(options.headers || {}) }
      const res = await fetchImpl(cred.base + path, { ...options, headers, redirect: "error" })
      if (res.status !== 401 || attempt >= 1) return res
      await res.body?.cancel().catch(() => {})
      tokens = await token(ref, tokens.cfToken)
    }
  }

  function rememberAlias(row) {
    if (!row?.modelName) return
    for (const name of [row.modelName, row.displayName]) {
      if (typeof name !== "string" || !name) continue
      aliases.set(name, row.modelName)
      aliases.set(name.trim().toLowerCase(), row.modelName)
    }
  }

  // Resolves whatever the client asked for onto a modelName Space serves.
  // Clients often strip the plan suffix ("Qwen3.8-27B" for
  // "Qwen3.8-27B-TokenPlan"), and the bare name is the text-only entry.
  function canonicalModel(model) {
    if (typeof model !== "string" || !model) return model
    const direct = aliases.get(model) ?? aliases.get(model.trim().toLowerCase())
    if (direct) return direct
    const base = model.trim().toLowerCase()
    let fallback = null
    for (const [name, canonical] of aliases) {
      if (!name.toLowerCase().startsWith(base + "-")) continue
      if (caps.get(canonical)?.image) return canonical
      fallback ??= canonical
    }
    return fallback ?? model
  }

  async function models(ref) {
    // Client-scoped catalog first (full list), then Space's assistant fallback.
    for (const path of [clientModelsPath(version), MODELS_PATH]) {
      let res
      try {
        res = await signedRequest(ref, path, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(30000) })
      } catch { continue }
      if (!res.ok) { await res.body?.cancel().catch(() => {}); continue }
      const body = await res.json().catch(() => null)
      const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.data?.list) ? body.data.list : Array.isArray(body?.list) ? body.list : Array.isArray(body?.models) ? body.models : null
      const catalog = {}
      for (const row of rows || []) {
        // Space hides/marks unusable entries itself; never advertise those.
        if (row?.visible === false || row?.disabled === true || row?.enabled === false || row?.policyState === "disabled") continue
        rememberAlias(row)
        const mapped = modelRow(row)
        if (mapped) catalog[mapped.id] = mapped
      }
      if (Object.keys(catalog).length) {
        for (const [id, mapped] of Object.entries(catalog)) caps.set(id, { image: mapped.attachment === true })
        return catalog
      }
    }
    const cred = await readCredential(ref, env)
    const snapshot = {}
    for (const row of cred.modelSnapshot || []) {
      const mapped = modelRow(row)
      if (mapped) snapshot[mapped.id] = { ...mapped, options: { ...(mapped.options || {}), source: "space-snapshot" } }
    }
    if (Object.keys(snapshot).length) return snapshot
    throw new Error("无法获取 CodeFree Space 模型目录，请稍后重试")
  }

  async function chat(ref, input, init) {
    const req = input instanceof Request ? input : new Request(input, init)
    const url = new URL(req.url)
    if (req.method !== "POST" || !/\/chat\/completions$/.test(url.pathname)) {
      throw new Error("CodeFree Space 插件仅支持 POST /chat/completions")
    }
    const raw = await req.text()
    let parsed
    try { parsed = JSON.parse(raw) } catch { throw new Error("CodeFree Space 请求体不是合法 JSON") }
    if (typeof parsed.model !== "string" || !parsed.model) throw new Error("CodeFree Space 请求缺少模型名称")
    // Space only understands `text` and `image_url` parts; rewrite anything else
    // the client dialect carried (see normalizeMessages).
    const normalized = normalizeMessages(parsed.messages)
    parsed.messages = normalized.messages
    // The client may ask for a display name ("DeepSeek-V4.1-Flash-1017"), but
    // only the catalog's `-TokenPlan` entry accepts images; resolve it first.
    if (!aliases.size) await models(ref).catch(() => {})
    const canonical = canonicalModel(parsed.model)
    const renamed = canonical !== parsed.model
    if (renamed) parsed.model = canonical
    const body = normalized.changed || renamed ? JSON.stringify(parsed) : raw
    const hadImages = normalized.images > 0
    const headers = new Headers(req.headers)
    // Never forward credentials that target some other upstream.
    for (const name of ["authorization", "cookie", "x-api-key", "api-key", "apikey", "x-cf-token", "x-cf-signature", "x-cf-nonce", "x-cf-timestamp", "x-cf-appid"]) headers.delete(name)
    headers.set("content-type", "application/json")
    headers.set("subService", env.MAGPIE_CODEFREE_SPACE_SUB_SERVICE || "codefree-ide-agent-external")
    headers.set("modelName", parsed.model)
    headers.set("sessionId", headers.get("sessionId") || headers.get("x-session-affinity") || randomUUID())
    headers.set("reqId", headers.get("reqId") || randomUUID())
    const response = await signedRequest(ref, CHAT_PATH, { method: "POST", headers: Object.fromEntries(headers.entries()), body, signal: req.signal })
    if (response.status !== 400) return response
    const dump = await writeRejectionDump(env, { parsed, body, model: parsed.model, subService: headers.get("subService"), sessionId: headers.get("sessionId") }, response)
    return explainRejection(response, { model: parsed.model, hadImages, dropped: normalized.dropped, knownImage: caps.get(parsed.model)?.image, dump })
  }

  return { token, models, chat }
}

// Summarises a rejected request without keeping megabytes of base64, so a
// report of "still 400" can be diagnosed from the file instead of a retry.
function summarizePart(part) {
  if (typeof part === "string") return { type: "string", length: part.length }
  if (!part || typeof part !== "object") return { type: typeof part }
  const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url
  const summary = { type: part.type ?? null, keys: Object.keys(part).slice(0, 8) }
  if (typeof part.text === "string") summary.textLength = part.text.length
  if (typeof url === "string") {
    const comma = url.indexOf(",")
    summary.urlPrefix = url.slice(0, 40)
    summary.urlLength = url.length
    summary.urlKind = /^data:/i.test(url) ? "data" : /^https?:/i.test(url) ? "remote" : "other"
    summary.hasWhitespace = /\s/.test(url)
    if (comma > 0 && /^data:/i.test(url)) summary.mime = url.slice(5, comma).split(";")[0]
  }
  return summary
}

async function writeRejectionDump(env, { parsed, body, model, subService, sessionId }, response) {
  const path = rejectPath(env)
  try {
    const text = await response.clone().text()
    const dump = {
      at: new Date().toISOString(),
      model,
      subService,
      sessionId,
      bodyBytes: body.length,
      topLevel: Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== "messages").map(([key, value]) => [key, Array.isArray(value) ? { array: value.length } : typeof value === "object" && value !== null ? { object: Object.keys(value).slice(0, 8) } : value])),
      messageCount: Array.isArray(parsed.messages) ? parsed.messages.length : 0,
      messages: (Array.isArray(parsed.messages) ? parsed.messages : []).map((message) => ({
        role: message?.role ?? null,
        keys: message && typeof message === "object" ? Object.keys(message) : [],
        content: typeof message?.content === "string" ? { type: "string", length: message.content.length } : Array.isArray(message?.content) ? message.content.map(summarizePart) : message?.content === null ? null : typeof message?.content,
      })),
      response: { status: response.status, body: text.slice(0, 500) },
    }
    await writeJsonAtomic(path, dump)
    return path
  } catch { return null }
}

// Space answers a bare-text 400 "Bad Request" for anything it cannot bind:
// an unsupported content-part type, an image without a clean data: URL, or an
// image sent to a text-only model. That message alone gives the caller nothing
// to act on, so translate it into an OpenAI-shaped error with the actual cause.
async function explainRejection(response, { model, hadImages, dropped, knownImage, dump }) {
  const text = await response.text().catch(() => "")
  if (!/^Bad (Request|body)/.test(text.trim())) {
    return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers })
  }
  const where = dump ? `；请求结构已写入 ${dump}` : ""
  let message = `CodeFree Space 拒绝了请求（400 ${text.trim()}）`
  if (dropped.length) {
    message += `：上游只接受 text 与 image_url 内容块，已丢弃 ${dropped.length} 个不受支持的内容块（${[...new Set(dropped)].join("、")}）${where}`
  } else if (hadImages && knownImage === false) {
    message += `：模型 ${model} 不接受图片内容，请改用多模态模型（DeepSeek-V4.1-Flash-1017 / Qwen3.8-27B）或移除图片后重试`
  } else if (hadImages) {
    message += `：图片已按 text/image_url 规范转发但仍被拒，多半是图片格式或负载不被接受（例如 SVG、URL 编码、非标准 base64）${where}`
  } else {
    message += `：请检查请求体（模型名、消息结构或 max_tokens 是否超出模型上限）${where}`
  }
  return new Response(JSON.stringify({ error: { message, type: "invalid_request_error", code: null, param: null } }), {
    status: response.status, headers: { "content-type": "application/json" },
  })
}

// ---- content-part normalisation ----

const TEXT_PART_TYPES = new Set(["text", "input_text", "output_text"])
const IMAGE_PART_TYPES = new Set(["image_url", "image", "input_image"])
const DATA_URL = /^data:/i
const REMOTE_URL = /^https?:\/\//i

function sniffImageMime(base64) {
  if (base64.startsWith("iVBORw0KGgo")) return "image/png"
  if (base64.startsWith("/9j/")) return "image/jpeg"
  if (base64.startsWith("R0lGOD")) return "image/gif"
  if (base64.startsWith("UklGR")) return "image/webp"
  if (base64.startsWith("Qk")) return "image/bmp"
  return "image/png"
}

// Space requires a data: URL whose payload is clean base64: a wrapped line, a
// trailing space, an SVG or a percent-encoded payload are all rejected with the
// same bare 400, so rebuild the URL instead of trusting the caller's copy.
const BASE64_PAYLOAD = /^[A-Za-z0-9+/]+={0,2}$/

function asImageUrl(value) {
  if (typeof value !== "string") return ""
  const trimmed = value.trim()
  if (!trimmed) return ""
  if (REMOTE_URL.test(trimmed)) return trimmed
  if (DATA_URL.test(trimmed)) {
    const comma = trimmed.indexOf(",")
    if (comma < 0) return ""
    const meta = trimmed.slice(5, comma).replace(/\s+/g, "")
    const payload = trimmed.slice(comma + 1).replace(/\s+/g, "")
    const base64 = /;base64$/i.test(meta)
    const mime = meta.replace(/;base64$/i, "").split(";")[0].toLowerCase()
    // Space only decodes raster base64; SVG and percent-encoded payloads are
    // rejected outright, so report them as unsupported instead of forwarding.
    if (mime === "image/svg+xml" || !base64 || !payload) return ""
    if (!BASE64_PAYLOAD.test(payload)) return ""
    return `data:${mime || sniffImageMime(payload)};base64,${payload}`
  }
  if (/^[A-Za-z0-9+/\s=]+$/.test(trimmed)) return `data:${sniffImageMime(trimmed)};base64,${trimmed.replace(/\s+/g, "")}`
  return ""
}

function imageUrlOf(part) {
  const direct = part.image_url ?? part.imageUrl ?? part.url
  if (typeof direct === "string") return asImageUrl(direct)
  if (direct && typeof direct === "object") {
    const url = asImageUrl(direct.url)
    if (url) return url
  }
  const source = part.source
  if (source && typeof source === "object") {
    const url = asImageUrl(source.url)
    if (url) return url
    if (typeof source.data === "string" && source.data) {
      const mime = typeof source.media_type === "string" && source.media_type ? source.media_type : sniffImageMime(source.data)
      return `data:${mime};base64,${source.data.replace(/\s+/g, "")}`
    }
  }
  if (typeof part.data === "string" && part.data) {
    const mime = typeof part.media_type === "string" ? part.media_type : typeof part.mime_type === "string" ? part.mime_type : sniffImageMime(part.data)
    return `data:${mime};base64,${part.data.replace(/\s+/g, "")}`
  }
  return ""
}

function detailOf(part) {
  const detail = typeof part.detail === "string" ? part.detail : part.image_url && typeof part.image_url === "object" ? part.image_url.detail : undefined
  return ["auto", "low", "high"].includes(detail) ? detail : undefined
}

// Rewrites every message body into the two part types Space accepts. Returns
// the rewritten messages plus what had to be dropped, so callers can explain a
// rejection instead of surfacing a bare 400.
export function normalizeMessages(messages) {
  const list = Array.isArray(messages) ? messages : []
  const out = []
  const dropped = []
  let images = 0
  let changed = false
  for (const message of list) {
    if (!message || typeof message !== "object" || Array.isArray(message)) { out.push(message); continue }
    const legacy = Array.isArray(message.images) ? message.images : null
    const content = message.content
    if (!Array.isArray(content) && !legacy) { out.push(message); continue }
    changed = true
    const parts = []
    if (typeof content === "string" && content) parts.push({ type: "text", text: content })
    for (const part of Array.isArray(content) ? content : []) {
      if (typeof part === "string") { parts.push({ type: "text", text: part }); continue }
      if (!part || typeof part !== "object") continue
      const type = typeof part.type === "string" ? part.type.toLowerCase() : ""
      if (TEXT_PART_TYPES.has(type) || (!type && typeof part.text === "string")) {
        if (typeof part.text === "string" && part.text) parts.push({ type: "text", text: part.text })
        continue
      }
      if (IMAGE_PART_TYPES.has(type) || part.image_url !== undefined) {
        const url = imageUrlOf(part)
        if (!url) { dropped.push(type || "image"); continue }
        const detail = detailOf(part)
        parts.push({ type: "image_url", image_url: detail ? { url, detail } : { url } })
        images++
        continue
      }
      dropped.push(type || "unknown")
    }
    for (const image of legacy ?? []) {
      const url = imageUrlOf(image && typeof image === "object" ? image : {})
      if (!url) { dropped.push("images"); continue }
      parts.push({ type: "image_url", image_url: { url } })
      images++
    }
    const next = { ...message }
    delete next.images
    // An assistant turn that only carried tool_calls keeps a null body.
    next.content = parts.length ? parts : content == null ? null : ""
    out.push(next)
  }
  return { messages: out, dropped, images, changed }
}

export function modelRow(m) {
  if (!m?.modelName) return null
  const image = m.modelType === "multimodal"
  const input = Number(m.maxTokens) || 184000, output = Number(m.maxOutputTokens) || 16000
  return {
    id: m.modelName, name: m.displayName || m.modelName,
    limit: { context: Number(m.maxTotalTokens) || input + output, output },
    reasoning: true, tool_call: true, attachment: image,
    interleaved: { field: "reasoning_content" },
    modalities: { input: image ? ["text", "image"] : ["text"], output: ["text"] },
    ...(m.accessMode === undefined ? {} : { options: { accessMode: m.accessMode } }),
  }
}

export async function pkceChallenge(verifier) {
  return createHash("sha256").update(verifier).digest("base64url")
}

export function newVerifier() {
  return randomBytes(48).toString("base64url")
}

export { writeJsonAtomic, readJson }
