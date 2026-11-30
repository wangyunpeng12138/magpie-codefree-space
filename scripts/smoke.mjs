// Uses the real logged-in account. Model requests consume a little quota.
// Never print credentials, auth results, headers or raw error responses.
import { BASE, statePath, authFilePath, readCredential, createRuntime } from "../runtime.mjs"

const args = process.argv.slice(2)
const ref = { source: args.includes("--file") ? "file" : "space", path: args.includes("--file") ? authFilePath() : statePath(), userId: "" }
const cred = await readCredential(ref)
console.log(JSON.stringify({ source: ref.source, base: cred.base, appId: cred.appId ? cred.appId.slice(0, 8) + "…" : "(none)", userId: String(cred.userId).slice(0, 3) + "***" + String(cred.userId).slice(-3), tokenValid: !!cred.cfToken && cred.cfTokenExpiresAt > Date.now() }))
const runtime = createRuntime()
const models = await runtime.models(ref)
console.log("Live catalog:", Object.keys(models).join(", "))
if (!args.includes("--chat")) process.exit(0)
const model = Object.keys(models).find((m) => /DeepSeek|Qwen|GLM/i.test(m)) || Object.keys(models)[0]
const response = await runtime.chat(ref, BASE + "/v1/chat/completions", {
  method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(120000),
  body: JSON.stringify({ model, stream: true, max_tokens: 64, thinking: { type: "disabled" }, messages: [{ role: "user", content: "Reply only OK." }] }),
})
console.log("Chat HTTP:", response.status, "Content-Type:", response.headers.get("content-type"))
if (!response.ok) { await response.body?.cancel(); process.exit(1) }
const text = await response.text()
let content = "", reasoning = "", chunks = 0, done = false
for (const line of text.split(/\r?\n/)) {
  if (!line.startsWith("data:")) continue
  const value = line.slice(5).trim()
  if (value === "[DONE]") { done = true; continue }
  try {
    const data = JSON.parse(value); chunks++
    content += data.choices?.[0]?.delta?.content || data.choices?.[0]?.message?.content || ""
    reasoning += data.choices?.[0]?.delta?.reasoning_content || ""
  } catch {}
}
console.log(JSON.stringify({ model, chunks, done, content: content.slice(0, 100), reasoningCharacters: reasoning.length }))
if (!done || !chunks || !content) process.exit(1)
