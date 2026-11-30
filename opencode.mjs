// Non-official. Run `magpie plugin add` first, then read the on-disk
// CodeFree Space credential and store a file reference (never the token
// itself) in the OpenCode auth store.
import { ID, BASE, statePath, authFilePath, localKey, parseLocalKey, readCredential, createRuntime } from "./runtime.mjs"

async function connectSource() {
  const authPath = authFilePath()
  const dbPath = statePath()
  const tryPaths = [[authPath, "file"], [dbPath, "space"]]
  const errors = []
  for (const [path, source] of tryPaths) {
    const probe = { source, path, userId: "" }
    try {
      const cred = await readCredential(probe)
      return { source, path, userId: cred.userId, credential: cred }
    } catch (error) { errors.push(`${source}: ${error.message}`) }
  }
  throw new Error(["未找到可用的 CodeFree Space 登录态：", ...errors].join("\n"))
}

export const CodeFreeSpaceAuthPlugin = async () => {
  const runtime = createRuntime()
  return {
    config: async (config) => {
      config.provider ??= {}
      config.provider[ID] ??= {
        name: "CodeFree Space（本机登录）",
        npm: "@ai-sdk/openai-compatible",
        api: BASE + "/v1",
        models: {},
      }
    },
    auth: {
      provider: ID,
      methods: [
        {
          type: "oauth",
          label: "读取本机 CodeFree Space 登录态",
          async authorize({ callback }) {
            const { source, path, userId, credential } = await connectSource()
            const submit = async () => {
              const ref = { source, path, userId }
              await runtime.token(ref)
              await runtime.models(ref).catch(() => null)
              return { type: "success", key: localKey(path, userId, source), accountId: userId }
            }
            if (callback) return await callback({ type: "authorized" }).then(() => submit())
            return await submit()
          },
        },
      ],
      async loader(getAuth) {
        const auth = getAuth ? await getAuth() : null
        const ref = parseLocalKey(auth ?? {})
        const userId = auth?.accountId
        return {
          baseURL: BASE + "/v1",
          apiKey: "local-file",
          fetch: (input, init) => runtime.chat({ ...ref, userId: userId ?? ref.userId }, input, init),
        }
      },
    },
    provider: {
      id: ID,
      async models(provider, { auth } = {}) {
        const ref = parseLocalKey(auth ?? provider)
        const userId = auth?.accountId
        return await runtime.models({ ...ref, userId: userId ?? ref.userId })
      },
    },
  }
}

export default CodeFreeSpaceAuthPlugin
