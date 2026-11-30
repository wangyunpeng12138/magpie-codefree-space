// The other way to sign in: a PKCE login that does not require the Space
// app to be running. The authorize URL is opened in the browser; the
// redirected codefree:// address (or the bare code) is pasted back here.
// The tokens are written to the plugin's own auth file
// (~/.codefree-space/auth.json), never to the app's state.vscdb.
import { createHash, randomBytes } from "node:crypto"
import { spawn } from "node:child_process"
import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import { createInterface } from "node:readline/promises"
import { BASE, VERSION, authFilePath, locateAppRoot, readSrdEncrypt, loadSecrets, signature, createRuntime, writeJsonAtomic } from "../runtime.mjs"

const AUTHORIZE_PATH = "/login/oauth/authorize"
const TOKEN_PATH = "/login/oauth/access_token"
const REDIRECT_PATH = "/login/oauth-srdcloud-redirect"
const USER_PATH = "/api/usercenterbackend/users/v1/get-user-front"

const base = process.env.MAGPIE_CODEFREE_SPACE_BASE || BASE
const authPath = authFilePath()
const appRoot = locateAppRoot()
const secrets = appRoot ? await readSrdEncrypt(appRoot).catch(() => null) : null
const envSecrets = await loadSecrets()
const clientId = process.env.OAUTH2_CLIENT_ID || secrets?.clientId || envSecrets?.clientId
const signingSecret = secrets?.signingSecret || envSecrets?.signingSecret || ""
const host = secrets?.httpServerHost || envSecrets?.httpServerHost || base
const redirectUri = host + REDIRECT_PATH
if (!clientId) {
  console.error("Could not read CodeFree Space's OAuth client id (OAUTH2_CLIENT_ID).")
  console.error("Locate the Space installation (resources\\app) and set MAGPIE_CODEFREE_SPACE_APP to its directory.")
  process.exit(1)
}
const verifier = randomBytes(48).toString("base64url")
const codeChallenge = createHash("sha256").update(verifier).digest("base64url")
const url = new URL(AUTHORIZE_PATH, host)
url.search = new URLSearchParams({
  client_id: clientId,
  redirect_uri: redirectUri,
  state: "magpie-codefree-space",
  response_type: "code",
  code_challenge: codeChallenge,
  code_challenge_method: "S256",
})
console.log("1. Complete the sign-in in the browser that just opened.")
console.log("   " + url.href)
if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url.href], { stdio: "ignore", windowsHide: true, detached: true })
else if (process.platform === "darwin") spawn("open", [url.href], { stdio: "ignore", detached: true })
else spawn("xdg-open", [url.href], { stdio: "ignore", detached: true })
const rl = createInterface({ input: process.stdin, output: process.stdout })
const answer = (await rl.question("2. Paste the redirected codefree://…?code=… address (or the bare code): ")).trim()
rl.close()
const code = /[?&]code=([^&\s]+)/.exec(answer)?.[1] || answer
if (!code) { console.error("No authorization code found in the input."); process.exit(1) }
const exchange = new URL(TOKEN_PATH, host)
exchange.search = new URLSearchParams({
  grant_type: "authorization_code",
  client_id: clientId,
  code,
  redirect_uri: redirectUri,
  code_verifier: verifier,
})
console.log("3. Exchanging the code for tokens…")
const tokenResponse = await fetch(exchange, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30000) })
if (!tokenResponse.ok) {
  console.error("Token exchange failed: HTTP", tokenResponse.status)
  await tokenResponse.body?.cancel()
  process.exit(1)
}
const tokens = await tokenResponse.json().catch(() => null)
const cfToken = tokens?.x_cf_token || tokens?.access_token
const refreshToken = tokens?.x_cf_refresh_token || tokens?.refresh_token
if (!cfToken || !refreshToken) { console.error("Token exchange response is missing tokens."); process.exit(1) }
const now = Date.now()
const expiresIn = Number(tokens.x_cf_token_expires_in ?? tokens.expires_in ?? 7200)
const refreshExpiresIn = Number(tokens.x_cf_refresh_token_expires_in ?? tokens.refresh_token_expires_in ?? 604800)
// The account's own id: from the exchange, else the front-user endpoint.
let userId = String(tokens.userId || tokens.user_id || "")
if (!userId) {
  try {
    const headers = {
      userId: "", clientType: "codefree-ide", clientVersion: VERSION,
      apiBase: base, appId: clientId, "X-Codefree-Quota-Schema": "1",
      "X-Cf-Token": cfToken, ...signature("GET", clientId, signingSecret),
    }
    const res = await fetch(base + USER_PATH, { headers, redirect: "error", signal: AbortSignal.timeout(20000) })
    if (res.ok) {
      const body = await res.json().catch(() => null)
      userId = String(body?.data?.userId || body?.data?.userAccount || body?.userId || "")
    } else await res.body?.cancel().catch(() => {})
  } catch {}
}
const auth = {
  version: 1,
  userId,
  appId: clientId,
  baseURL: base,
  signingSecret,
  cfToken,
  cfTokenExpiresAt: now + expiresIn * 1000,
  refreshToken,
  refreshTokenExpiresAt: now + refreshExpiresIn * 1000,
}
await mkdir(dirname(authPath), { recursive: true })
await writeJsonAtomic(authPath, auth)
console.log("Signed in. Tokens written to " + authPath)
console.log(JSON.stringify({ userId: userId ? userId.slice(0, 3) + "***" : "(unknown)", base, appId: clientId.slice(0, 8) + "…", cfTokenExpiresAt: new Date(auth.cfTokenExpiresAt).toISOString(), refreshTokenExpiresAt: new Date(auth.refreshTokenExpiresAt).toISOString() }))
const runtime = createRuntime()
const ref = { source: "file", path: authPath, userId }
try {
  const models = await runtime.models(ref)
  console.log("Live catalog:", Object.keys(models).join(", "))
} catch (error) {
  console.error("Model catalog unavailable:", error.message)
}
