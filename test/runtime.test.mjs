import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile, readFile, rm, chmod } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHmac } from "node:crypto"
import { BASE, createRuntime, readCredential, signature, localKey, parseLocalKey, validateBase, sidecarPath, normalizeMessages } from "../runtime.mjs"
import { sqliteLookup } from "../sqlite-readonly.mjs"
import { CodeFreeSpaceAuthPlugin } from "../opencode.mjs"

const USER_KEY = "srdcloud.codefree-ide"
const AGENT_KEY = "srdcloud.srdcloud-chat-agent"
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const refreshed = (suffix = "new") => json({ x_cf_token: `access-${suffix}`, x_cf_refresh_token: `refresh-${suffix}`, expires_in: 7200, refresh_token_expires_in: 604800 })
const stubSecrets = async () => ({ clientSecret: "client-secret", clientId: "", signingSecret: "", httpServerHost: "" })
const h = (init) => init.headers instanceof Headers ? init.headers : new Headers(init.headers)

async function tempDir(t, prefix = "magpie-codefree-space-test-") {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

// Builds the same two ItemTable rows a logged-in Space keeps. `big` adds a
// ~100 KB value (overflow pages), `fallback` a size that lands in the
// minLocal fallback branch of the local-payload formula.
async function spaceFixture(t, { big = false, fallback = false } = {}) {
  const dir = await tempDir(t)
  const path = join(dir, "state.vscdb")
  const now = Date.now()
  const user = {
    "srd-copilot.updateUserCache": {
      userId: "123", userAccount: "user@example.com", name: "User",
      cfToken: "access-old", cfTokenExpiresAt: now - 1000,
      refreshToken: "refresh-old", refreshTokenExpiresAt: now + 86400000,
      "X-Cf-AppId": "client",
      ...(big ? { note: "x".repeat(100000) } : {}),
    },
  }
  const agent = {
    "srdcloud.user.info": { userId: "123", userAccount: "user@example.com", cfToken: "access-old", baseURL: BASE, appId: "client", signingSecret: "secret" },
    "srdcloud.project.info": { id: "0", gitUrl: "" },
    "srdcloud.model.list": [{ modelName: "snapshot-model", displayName: "Snapshot model", maxTokens: 1000, modelType: "chat", accessMode: "LEGACY" }],
  }
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(path)
  db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
  db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(USER_KEY, JSON.stringify(user))
  db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(AGENT_KEY, JSON.stringify(agent))
  if (fallback) {
    const long = { text: "x".repeat(28700) }
    db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run("terminal.history.entries.commands", JSON.stringify(long))
  }
  db.close()
  return { source: "space", path, userId: "123" }
}

async function fileFixture(t) {
  const dir = await tempDir(t)
  const path = join(dir, "auth.json")
  const now = Date.now()
  await writeFile(path, JSON.stringify({
    version: 1, userId: "123", appId: "client", baseURL: BASE, signingSecret: "secret",
    cfToken: "access-old", cfTokenExpiresAt: now - 1000,
    refreshToken: "refresh-old", refreshTokenExpiresAt: now + 86400000,
  }))
  return { source: "file", path, userId: "123" }
}

test("pure-JS SQLite reader matches node:sqlite, follows overflow, rejects garbage", async (t) => {
  const ref = await spaceFixture(t, { big: true, fallback: true })
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(ref.path, { readOnly: true })
  const expected = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(USER_KEY).value
  const agentRow = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(AGENT_KEY).value
  const fallbackRow = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get("terminal.history.entries.commands").value
  db.close()
  const actual = await sqliteLookup(ref.path, "ItemTable", USER_KEY)
  assert.equal(actual.toString("utf8"), expected.toString("utf8"))
  assert.equal((await sqliteLookup(ref.path, "ItemTable", AGENT_KEY)).toString("utf8"), agentRow.toString("utf8"))
  assert.equal((await sqliteLookup(ref.path, "ItemTable", "terminal.history.entries.commands")).toString("utf8"), fallbackRow.toString("utf8"))
  assert.equal(await sqliteLookup(ref.path, "ItemTable", "missing"), null)
  const dir = await tempDir(t)
  const garbage = join(dir, "garbage.vscdb")
  await writeFile(garbage, "this is not a database")
  await assert.rejects(sqliteLookup(garbage, "ItemTable", USER_KEY))
})

test("signature follows Space's newline canonicalization with the base64 signing secret", () => {
  const actual = signature("post", "client", "secret", 123, "nonce")
  const expected = createHmac("sha256", Buffer.from("secret", "base64")).update("POST\nclient\n123\nnonce").digest("base64")
  assert.equal(actual["X-Cf-Signature"], expected)
  assert.equal(actual["X-Cf-AppId"], "client")
  assert.equal(actual["X-Cf-Timestamp"], "123")
})

test("local references pin identity, reject untrusted upstreams", async (t) => {
  const ref = await spaceFixture(t)
  assert.deepEqual(parseLocalKey({ type: "api", key: localKey(ref.path, ref.userId, "space") }), ref)
  assert.throws(() => parseLocalKey({ type: "api", key: "sk-user-secret" }), /请先连接/)
  await assert.rejects(readCredential({ ...ref, userId: "456" }), /账号已改变/)
  for (const url of ["http://www.srdcloud.cn", "https://evil.example", "https://www.srdcloud.cn@evil.example", BASE + "/nested", BASE + "?token=x"]) assert.throws(() => validateBase(url))
})

test("concurrent model discovery refreshes once and persists rotated tokens into state.vscdb", async (t) => {
  const ref = await spaceFixture(t)
  let refreshes = 0, catalogs = 0
  const runtime = createRuntime({ fetchImpl: async (url, init) => {
    if (url.includes("access_token")) {
      refreshes++
      assert.equal(init.body.get("grant_type"), "refresh_x_cf_token")
      assert.equal(init.body.get("x_cf_refresh_token"), "refresh-old")
      assert.equal(init.body.get("client_id"), "client")
      assert.equal(init.body.get("client_secret"), "client-secret")
      await new Promise((r) => setTimeout(r, 20))
      return refreshed()
    }
    catalogs++
    assert.equal(url, BASE + "/api/acbackend/modelmgr/v1/clients/codefree-ide/versions/1.127.0")
    assert.equal(h(init).get("x-cf-token"), "access-new")
    assert.equal(h(init).get("userid"), "123")
    assert.equal(h(init).get("x-cf-appid"), "client")
    assert.equal(init.redirect, "error")
    return json({ optResult: 0, data: [{ modelName: "live-model", displayName: "Live model", maxTokens: 100, maxOutputTokens: 20 }] })
  }, secretsLoader: stubSecrets })
  const results = await Promise.all([runtime.models(ref), runtime.models(ref), runtime.models(ref)])
  assert.equal(refreshes, 1); assert.equal(catalogs, 3)
  assert.equal(results[0]["live-model"].limit.context, 120)
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(ref.path, { readOnly: true })
  const user = JSON.parse(db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(USER_KEY).value)
  const agent = JSON.parse(db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(AGENT_KEY).value)
  db.close()
  assert.equal(user["srd-copilot.updateUserCache"].cfToken, "access-new")
  assert.equal(user["srd-copilot.updateUserCache"].refreshToken, "refresh-new")
  assert.equal(user["srd-copilot.updateUserCache"].userAccount, "user@example.com")
  assert.equal(agent["srdcloud.user.info"].cfToken, "access-new")
  assert.equal(agent["srdcloud.model.list"][0].modelName, "snapshot-model")
  assert.ok(!JSON.stringify(user).includes("refresh-old"))
})

test("model catalog falls back to the on-disk snapshot when the endpoint fails", async (t) => {
  const ref = await spaceFixture(t)
  const runtime = createRuntime({ fetchImpl: async (url) => url.includes("access_token") ? refreshed() : json({ error: "down" }, 503), secretsLoader: stubSecrets })
  const models = await runtime.models(ref)
  assert.equal(models["snapshot-model"].name, "Snapshot model")
  assert.equal(models["snapshot-model"].options.source, "space-snapshot")
})

test("client-scoped catalog is preferred and the assistant endpoint is only the fallback", async (t) => {
  const ref = await spaceFixture(t)
  const seen = []
  const client = (body) => json(body)
  let runtime = createRuntime({ fetchImpl: async (url) => {
    if (url.includes("access_token")) return refreshed()
    seen.push(url)
    if (url.includes("/modelmgr/v1/clients/")) return client({ optResult: 0, data: [] })
    return client({ optResult: 0, data: [
      { modelName: "GLM-5.3", displayName: "GLM-5.3", maxTokens: 184000, maxOutputTokens: 16000 },
      { modelName: "DeepSeek-V4.1-Flash-1017", modelType: "multimodal" },
      { modelName: "hidden-model", visible: false },
      { modelName: "blocked-model", policyState: "disabled" },
    ] })
  }, secretsLoader: stubSecrets })
  const models = await runtime.models(ref)
  assert.equal(seen[0], BASE + "/api/acbackend/modelmgr/v1/clients/codefree-ide/versions/1.127.0")
  assert.equal(seen[1], BASE + "/api/aebackend/modelmanager/v1/assistant/models")
  assert.deepEqual(Object.keys(models).sort(), ["DeepSeek-V4.1-Flash-1017", "GLM-5.3"])
  assert.equal(models["DeepSeek-V4.1-Flash-1017"].attachment, true)

  // A healthy client catalog short-circuits the fallback entirely.
  seen.length = 0
  runtime = createRuntime({ fetchImpl: async (url) => {
    if (url.includes("access_token")) return refreshed()
    seen.push(url)
    return client({ optResult: 0, data: [{ modelName: "TeleXing4.0-29B-A4B" }] })
  }, secretsLoader: stubSecrets })
  assert.deepEqual(Object.keys(await runtime.models(ref)), ["TeleXing4.0-29B-A4B"])
  assert.equal(seen.length, 1)
})

test("chat remaps endpoint, strips foreign credentials and preserves tools and SSE byte-for-byte", async (t) => {
  const ref = await spaceFixture(t)
  const wire = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"echo","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n'
  const body = { model: "live-model", stream: true, messages: [{ role: "user", content: "hello" }], tools: [{ type: "function", function: { name: "echo", parameters: { type: "object", properties: {} } } }] }
  const runtime = createRuntime({ fetchImpl: async (url, init) => {
    if (url.includes("access_token")) return refreshed()
    assert.equal(url, BASE + "/api/acbackend/codechat/v1/completions")
    assert.deepEqual(JSON.parse(init.body), body)
    assert.equal(h(init).get("authorization"), null)
    assert.equal(h(init).get("cookie"), null)
    assert.equal(h(init).get("apikey"), null)
    assert.equal(h(init).get("x-cf-token"), "access-new")
    assert.equal(h(init).get("modelname"), "live-model")
    assert.equal(h(init).get("sessionid"), "conversation-123")
    assert.equal(h(init).get("subservice"), "codefree-ide-agent-external")
    assert.equal(h(init).get("codefreeclient"), "codefreeide")
    assert.equal(h(init).get("x-codefree-quota-schema"), "1")
    return new Response(wire, { headers: { "content-type": "text/event-stream" } })
  }, secretsLoader: stubSecrets })
  const response = await runtime.chat(ref, new Request("https://placeholder.invalid/v1/chat/completions", { method: "POST", headers: { authorization: "Bearer foreign", cookie: "foreign", apikey: "foreign", "x-cf-token": "foreign", "x-session-affinity": "conversation-123" }, body: JSON.stringify(body) }))
  assert.equal(await response.text(), wire)
  await assert.rejects(runtime.chat(ref, "https://placeholder.invalid/v1/responses", { method: "POST", body: "{}" }), /仅支持/)
})

test("foreign content parts are rewritten into the two shapes Space accepts", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
  const dataUrl = "data:image/png;base64," + png
  const { messages, dropped, images, changed } = normalizeMessages([
    { role: "system", content: "be brief" },
    { role: "user", content: [
      { type: "input_text", text: "look" },
      { type: "input_image", image_url: dataUrl },
      { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
    ] },
    { role: "user", content: [{ type: "text", text: "raw" }, { type: "image_url", image_url: { url: png } }] },
    { role: "user", content: "see", images: [{ image_url: { url: dataUrl } }] },
    { role: "user", content: [
      { type: "text", text: "files" },
      { type: "file", file: { file_data: "data:text/plain;base64,eA==" } },
      { type: "video_url", video_url: { url: "https://example.com/y.mp4" } },
    ] },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
  ])
  assert.equal(changed, true)
  assert.equal(images, 4)
  assert.equal(messages[0].content, "be brief")
  assert.deepEqual(messages[1].content, [
    { type: "text", text: "look" },
    { type: "image_url", image_url: { url: dataUrl } },
    { type: "image_url", image_url: { url: dataUrl } },
  ])
  assert.deepEqual(messages[2].content, [{ type: "text", text: "raw" }, { type: "image_url", image_url: { url: dataUrl } }])
  assert.deepEqual(messages[3].content, [{ type: "text", text: "see" }, { type: "image_url", image_url: { url: dataUrl } }])
  assert.equal(messages[3].images, undefined)
  assert.deepEqual(messages[4].content, [{ type: "text", text: "files" }])
  assert.deepEqual(dropped, ["file", "video_url"])
  assert.equal(messages[5].content, null)
})

test("chat forwards clean bodies untouched and explains a bare 400", async (t) => {
  const ref = await spaceFixture(t)
  const sent = []
  const dir = await tempDir(t)
  const env = { MAGPIE_CODEFREE_SPACE_AUTH_FILE: join(dir, "auth.json") }
  const runtime = createRuntime({ env, fetchImpl: async (url, init) => {
    if (url.includes("access_token")) return refreshed()
    if (url.includes("/modelmgr/")) return json({ optResult: 0, data: [{ modelName: "GLM-5.3", maxTokens: 1000, maxOutputTokens: 100 }] })
    sent.push(init.body)
    return new Response("Bad Request\n\n", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } })
  }, secretsLoader: stubSecrets })
  await runtime.models(ref)

  const clean = JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] })
  const plain = await runtime.chat(ref, BASE + "/v1/chat/completions", { method: "POST", body: clean })
  assert.equal(sent[0], clean)
  assert.match((await plain.json()).error.message, /请检查请求体/)

  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
  const withImage = (model) => JSON.stringify({
    model,
    messages: [{ role: "user", content: [{ type: "text", text: "x" }, { type: "image_url", image_url: { url: "data:image/png;base64," + png } }] }],
  })
  const textOnly = await runtime.chat(ref, BASE + "/v1/chat/completions", { method: "POST", body: withImage("GLM-5.3") }).then((r) => r.json())
  assert.match(textOnly.error.message, /不接受图片内容/)

  // A multimodal model that still refuses the image is a payload problem, and
  // the rejection dump must exist so the shape can be inspected afterwards.
  const multimodal = await runtime.chat(ref, BASE + "/v1/chat/completions", { method: "POST", body: withImage("vision-model") }).then((r) => r.json())
  assert.match(multimodal.error.message, /图片格式或负载不被接受/)
  assert.match(multimodal.error.message, /last-reject\.json/)
  const dump = JSON.parse(await readFile(join(dir, "last-reject.json"), "utf8"))
  assert.equal(dump.model, "vision-model")
  assert.equal(dump.messages[0].content[1].urlKind, "data")
  assert.equal(dump.messages[0].content[1].mime, "image/png")
  assert.equal(dump.messages[0].content[1].hasWhitespace, false)
  assert.ok(!JSON.stringify(dump).includes(png.slice(40)))

  const dropped = await runtime.chat(ref, BASE + "/v1/chat/completions", { method: "POST", body: JSON.stringify({
    model: "m", messages: [{ role: "user", content: [{ type: "file", file: { file_data: "x" } }] }],
  }) }).then((r) => r.json())
  assert.match(dropped.error.message, /已丢弃 1 个不受支持的内容块（file）/)
})

test("model names resolve onto the catalog entry that accepts images", async (t) => {
  const ref = await spaceFixture(t)
  const seen = []
  const runtime = createRuntime({ fetchImpl: async (url, init) => {
    if (url.includes("access_token")) return refreshed()
    if (url.includes("/modelmgr/")) return json({ optResult: 0, data: [
      { modelName: "DeepSeek-V4.1-Flash-1017-TokenPlan", displayName: "DeepSeek-V4.1-Flash-1017", modelType: "multimodal" },
      { modelName: "Qwen3.8-27B-TokenPlan", displayName: "Qwen3.8-27B（多模态）", modelType: "multimodal" },
      { modelName: "GLM-5.3-TokenPlan", displayName: "GLM-5.3", modelType: "chat" },
    ] })
    seen.push({ model: JSON.parse(init.body).model, header: h(init).get("modelname") })
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  }, secretsLoader: stubSecrets })
  await runtime.models(ref)
  for (const model of ["DeepSeek-V4.1-Flash-1017", "Qwen3.8-27B", "GLM-5.3", "unknown-model"]) {
    await runtime.chat(ref, BASE + "/v1/chat/completions", { method: "POST", body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }) })
  }
  assert.deepEqual(seen, [
    { model: "DeepSeek-V4.1-Flash-1017-TokenPlan", header: "DeepSeek-V4.1-Flash-1017-TokenPlan" },
    { model: "Qwen3.8-27B-TokenPlan", header: "Qwen3.8-27B-TokenPlan" },
    { model: "GLM-5.3-TokenPlan", header: "GLM-5.3-TokenPlan" },
    { model: "unknown-model", header: "unknown-model" },
  ])
})

test("data URLs are rebuilt: wrapped base64 repaired, SVG and encoded payloads dropped", () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
  const clean = "data:image/png;base64," + png
  const wrapped = "data:image/png;base64," + png.replace(/(.{20})/g, "$1\n")
  const svg = "data:image/svg+xml;base64," + Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"/>").toString("base64")
  const encoded = "data:image/png," + encodeURIComponent(png)
  const { messages, dropped, images } = normalizeMessages([{ role: "user", content: [
    { type: "text", text: "a" },
    { type: "image_url", image_url: { url: wrapped } },
    { type: "image_url", image_url: { url: "data:image/png;base64," + png + " " } },
    { type: "image_url", image_url: { url: svg } },
    { type: "image_url", image_url: { url: encoded } },
  ] }])
  assert.equal(images, 2)
  assert.deepEqual(messages[0].content.slice(1), [
    { type: "image_url", image_url: { url: clean } },
    { type: "image_url", image_url: { url: clean } },
  ])
  assert.deepEqual(dropped, ["image_url", "image_url"])
})

test("401 retries once with a new token; quota 429 is not refreshed", async (t) => {
  const ref = await spaceFixture(t)
  let refreshes = 0, calls = 0
  const runtime = createRuntime({ fetchImpl: async (url) => {
    if (url.includes("access_token")) return refreshed(String(++refreshes))
    if (url.includes("/modelmgr/") || url.includes("assistant/models")) return json({ data: [] })
    calls++
    return calls === 1 ? json({ error: "expired" }, 401) : json({ error: "quota" }, 429)
  }, secretsLoader: stubSecrets })
  const res = await runtime.chat(ref, BASE + "/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "live-model", messages: [] }) })
  assert.equal(res.status, 429); assert.equal(calls, 2); assert.equal(refreshes, 2)
})

test("failed refresh never changes the stored login", async (t) => {
  const ref = await spaceFixture(t)
  const before = await readFile(ref.path)
  const runtime = createRuntime({ fetchImpl: async () => json({ error: "invalid" }, 401), secretsLoader: stubSecrets })
  await assert.rejects(runtime.token(ref), /刷新失败/)
  assert.equal((await readFile(ref.path)).compare(before), 0)
  assert.equal(await readFile(sidecarPath(ref.path), "utf8").then(() => true, () => false), false)
})

test("unwritable database falls back to a sidecar the next read picks up", async (t) => {
  const ref = await spaceFixture(t)
  await chmod(ref.path, 0o444)
  t.after(() => chmod(ref.path, 0o666).catch(() => {}))
  const runtime = createRuntime({ fetchImpl: async (url) => url.includes("access_token") ? refreshed() : json({ data: [] }, 200), secretsLoader: stubSecrets })
  const tokens = await runtime.token(ref)
  assert.equal(tokens.cfToken, "access-new")
  const sidecar = JSON.parse(await readFile(sidecarPath(ref.path), "utf8"))
  assert.equal(sidecar.refreshToken, "refresh-new")
  await chmod(ref.path, 0o666)
  const cred = await readCredential(ref)
  assert.equal(cred.cfToken, "access-old")
  assert.equal(cred.refresh, "refresh-old")
  assert.equal(cred.sidecarRefresh, "refresh-new")
})

test("file login: refresh and atomic rewrite keep the file valid", async (t) => {
  const ref = await fileFixture(t)
  const runtime = createRuntime({ fetchImpl: async (url) => {
    assert.ok(url.includes("access_token"))
    return refreshed()
  }, secretsLoader: stubSecrets })
  const tokens = await runtime.token(ref)
  assert.equal(tokens.cfToken, "access-new")
  const saved = JSON.parse(await readFile(ref.path, "utf8"))
  assert.equal(saved.version, 1)
  assert.equal(saved.cfToken, "access-new")
  assert.equal(saved.refreshToken, "refresh-new")
  assert.equal(saved.baseURL, BASE)
  assert.ok(!JSON.stringify(saved).includes("refresh-old"))
})

test("authorize() takes no arguments and returns the callback flow magpie destructures", async (t) => {
  const ref = await spaceFixture(t)
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(ref.path)
  const user = JSON.parse(db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(USER_KEY).value)
  user["srd-copilot.updateUserCache"].cfTokenExpiresAt = Date.now() + 3600000
  db.prepare("UPDATE ItemTable SET value = ? WHERE key = ?").run(JSON.stringify(user), USER_KEY)
  db.close()

  const previousDb = process.env.MAGPIE_CODEFREE_SPACE_DB
  const previousFile = process.env.MAGPIE_CODEFREE_SPACE_AUTH_FILE
  process.env.MAGPIE_CODEFREE_SPACE_DB = ref.path
  process.env.MAGPIE_CODEFREE_SPACE_AUTH_FILE = join(ref.path + ".absent", "auth.json")
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error("offline") }
  t.after(() => {
    globalThis.fetch = originalFetch
    if (previousDb === undefined) delete process.env.MAGPIE_CODEFREE_SPACE_DB
    else process.env.MAGPIE_CODEFREE_SPACE_DB = previousDb
    if (previousFile === undefined) delete process.env.MAGPIE_CODEFREE_SPACE_AUTH_FILE
    else process.env.MAGPIE_CODEFREE_SPACE_AUTH_FILE = previousFile
  })

  const hooks = await CodeFreeSpaceAuthPlugin()
  // magpie calls authorize() with no arguments, then reads `callback` from the result.
  const flow = await hooks.auth.methods[0].authorize()
  assert.equal(typeof flow, "object")
  assert.equal(flow.method, "auto")
  assert.equal(flow.url, "")
  assert.equal(typeof flow.instructions, "string")
  assert.equal(typeof flow.callback, "function")
  const result = await flow.callback()
  assert.equal(result.type, "success")
  assert.equal(result.accountId, "123")
  assert.ok(String(result.key).startsWith("codefree-space-local:"))
  assert.equal(parseLocalKey({ type: "api", key: result.key }).path, ref.path)
})

test("missing/expired credentials make no network requests; plugin shape loads offline", async (t) => {
  const ref = await spaceFixture(t)
  const { DatabaseSync } = await import("node:sqlite")
  const db = new DatabaseSync(ref.path)
  const user = JSON.parse(db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(USER_KEY).value)
  user["srd-copilot.updateUserCache"].refreshTokenExpiresAt = 0
  db.prepare("UPDATE ItemTable SET value = ? WHERE key = ?").run(JSON.stringify(user), USER_KEY)
  db.close()
  const runtime = createRuntime({ fetchImpl: () => { throw new Error("must not send") } })
  await assert.rejects(runtime.token(ref), /已过期/)
  const hooks = await CodeFreeSpaceAuthPlugin()
  const cfg = {}; await hooks.config(cfg)
  assert.equal(cfg.provider["codefree-space"].npm, "@ai-sdk/openai-compatible")
  assert.equal(hooks.auth.methods[0].type, "oauth")
  await assert.rejects(hooks.auth.loader(async () => undefined), /请先连接/)
  await assert.rejects(hooks.provider.models({ models: {} }), /请先连接/)
})
