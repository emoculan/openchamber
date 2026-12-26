import { HOOKS_RUN_BUDGET_MS } from './events.js';

export const HOOKS_PLUGIN_ID = 'openchamber-hooks';
export const HOOKS_EVENT_ROUTE = '/api/openchamber/hooks/event';
export const HOOKS_CALLBACK_TIMEOUT_MS = HOOKS_RUN_BUDGET_MS + 60_000;

const PLUGIN_PACKAGE_JSON = `${JSON.stringify({
  name: HOOKS_PLUGIN_ID,
  version: '0.0.0',
  private: true,
  type: 'module',
  exports: { '.': './index.js' },
}, null, 2)}\n`;

export const HOOKS_PLUGIN_HELPERS = `const HOOKS_EVENT_ROUTE = ${JSON.stringify(HOOKS_EVENT_ROUTE)}
const HOOKS_CALLBACK_TIMEOUT_MS = ${HOOKS_CALLBACK_TIMEOUT_MS}
const HOOKS_FIELD_LIMIT_BYTES = 262144
const HOOKS_METADATA_LIMIT_BYTES = 65536
const HOOKS_PREVIEW_LENGTH = 2000

const hookValueBytes = (text) => {
  if (typeof Buffer !== "undefined") return Buffer.byteLength(text, "utf8")
  return new TextEncoder().encode(text).length
}

const boundedHookValue = (value, limit = HOOKS_FIELD_LIMIT_BYTES) => {
  if (value === undefined) return undefined
  try {
    const text = JSON.stringify(value)
    if (typeof text !== "string") return undefined
    if (hookValueBytes(text) <= limit) return JSON.parse(text)
    return { truncated: true, preview: text.slice(0, HOOKS_PREVIEW_LENGTH) }
  } catch {
    return { unserializable: true }
  }
}

const callHooks = async (callback, body) => {
  if (!callback || typeof callback.url !== "string" || typeof callback.token !== "string") {
    return { status: "inactive" }
  }
  try {
    const response = await fetch(new URL(HOOKS_EVENT_ROUTE, callback.url).href, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + callback.token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HOOKS_CALLBACK_TIMEOUT_MS),
    })
    if (!response.ok) return { status: "failed", reason: "http " + response.status }
    const answer = await response.json()
    return { status: "ok", answer: answer && typeof answer === "object" ? answer : null }
  } catch (error) {
    const name = error && typeof error === "object" && "name" in error ? String(error.name) : ""
    return { status: "failed", reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "unavailable" }
  }
}

const HOOKS_DEDUPE_STORE = Symbol.for("openchamber.hooks.eventDedupe")
const seenGlobalHookEvents = globalThis[HOOKS_DEDUPE_STORE] instanceof Map
  ? globalThis[HOOKS_DEDUPE_STORE]
  : new Map()
globalThis[HOOKS_DEDUPE_STORE] = seenGlobalHookEvents

const shouldReportGlobalHookEvent = (event) => {
  if (!event || typeof event !== "object") return false
  const data = event.data && typeof event.data === "object" ? event.data : {}
  let key = typeof event.id === "string" && event.id ? event.id : ""
  if (!key) {
    const sessionID = typeof data.sessionID === "string" ? data.sessionID : ""
    const created = typeof event.created === "number" || typeof event.created === "string" ? String(event.created) : ""
    if (sessionID && created) key = String(event.type || "") + ":" + sessionID + ":" + created
  }
  if (!key) return true
  const now = Date.now()
  const previous = seenGlobalHookEvents.get(key)
  if (typeof previous === "number" && now - previous < 120000) return false
  seenGlobalHookEvents.set(key, now)
  if (seenGlobalHookEvents.size > 2000) {
    for (const [entryKey, seenAt] of seenGlobalHookEvents) {
      if (now - seenAt > 120000) seenGlobalHookEvents.delete(entryKey)
    }
  }
  return true
}

const hookFailureReason = (failure, event) => {
  const timeout = failure && failure.reason === "timeout"
  if (timeout) return "OpenChamber hooks timed out before returning a decision for " + event
  const detail = failure && typeof failure.reason === "string" ? " (" + failure.reason + ")" : ""
  return "OpenChamber hooks could not be evaluated for " + event + detail
}
`;

export const createHooksSetupCode = ({ callbackExpr, isActiveExpr = 'true' }: { callbackExpr: string; isActiveExpr?: string }) => `    const hooksActive = () => Boolean(${isActiveExpr})
    const hooksDirectory = () => {
      try {
        const directory = ctx.location?.directory
        return typeof directory === "string" && directory ? directory : undefined
      } catch {
        return undefined
      }
    }
    const resolveHooksCallback = () => (${callbackExpr})
    const resolveHookAgent = async (event) => {
      if (typeof event?.agent === "string" && event.agent) return event.agent
      if (!event?.sessionID || typeof ctx.session?.get !== "function") return undefined
      try {
        const session = await ctx.session.get({ sessionID: event.sessionID })
        const agent = (session?.data ?? session)?.agent
        return typeof agent === "string" && agent ? agent : undefined
      } catch {
        return undefined
      }
    }
    const reportHookEvent = (event, sessionID, data, directory) => {
      if (!hooksActive()) return
      const callback = resolveHooksCallback()
      if (!callback) return
      void callHooks(callback, {
        event,
        directory: directory || hooksDirectory(),
        sessionID: typeof sessionID === "string" ? sessionID : undefined,
        data: data || {},
      })
    }
    const askHooks = async (event, sessionID, data) => {
      if (!hooksActive()) return { status: "inactive" }
      const callback = resolveHooksCallback()
      if (!callback) return { status: "inactive" }
      return await callHooks(callback, {
        event,
        directory: hooksDirectory(),
        sessionID: typeof sessionID === "string" ? sessionID : undefined,
        data: data || {},
      })
    }
    if (ctx.session?.hook) {
      await ctx.session.hook("prompt", async (event) => {
        const result = await askHooks("UserPromptSubmit", event.sessionID, {
          agent: await resolveHookAgent(event),
          message_id: event.messageID,
          prompt: boundedHookValue(event.prompt?.text),
          delivery: event.delivery,
          metadata: boundedHookValue(event.metadata, HOOKS_METADATA_LIMIT_BYTES),
        })
        if (result.status === "failed") {
          throw new Error(hookFailureReason(result, "UserPromptSubmit"))
        }
        const answer = result.answer
        if (!answer) return
        if (answer.blocked && typeof answer.blocked.reason === "string" && answer.blocked.reason) {
          throw new Error(answer.blocked.reason)
        }
        if (typeof answer.additionalContext === "string" && answer.additionalContext) {
          const text = typeof event.prompt?.text === "string" ? event.prompt.text : ""
          event.prompt.text = text ? text + "\\n\\n" + answer.additionalContext : answer.additionalContext
        }
      })
      try {
        await ctx.session.hook("compaction", (event) => {
          reportHookEvent("PreCompact", event.sessionID, {
            agent: event.agent,
            model: event.model,
            message_count: Array.isArray(event.messages) ? event.messages.length : undefined,
          })
        })
      } catch {}
      try {
        await ctx.session.hook("model.request", (event) => {
          reportHookEvent("ModelRequest", event.sessionID, {
            agent: event.agent,
            kind: event.kind,
            model: event.model,
          })
        })
      } catch {}
      try {
        await ctx.session.hook("experimental.model.resolve", (event) => {
          reportHookEvent("ModelResolve", event.sessionID, {
            agent: event.agent,
            kind: event.kind,
            model: event.model,
          })
        })
      } catch {}
      try {
        await ctx.session.hook("experimental.idle", (event) => {
          reportHookEvent("Stop", event.sessionID, {
            background: boundedHookValue(event.background, HOOKS_METADATA_LIMIT_BYTES),
          })
        })
      } catch {}
    }
    if (ctx.tool?.hook) {
      await ctx.tool.hook("execute.before", async (event) => {
        const result = await askHooks("PreToolUse", event.sessionID, {
          tool_name: event.tool,
          tool_use_id: event.id,
          message_id: event.messageID,
          agent: event.agent,
          codemode: event.codemode,
          tool_input: boundedHookValue(event.input),
        })
        if (result.status === "failed") {
          throw new Error(hookFailureReason(result, "PreToolUse"))
        }
        const answer = result.answer
        if (!answer) return
        if (answer.blocked && typeof answer.blocked.reason === "string" && answer.blocked.reason) {
          throw new Error(answer.blocked.reason)
        }
        if (Object.prototype.hasOwnProperty.call(answer, "updatedInput")) event.input = answer.updatedInput
      })
      await ctx.tool.hook("execute.after", (event) => {
        const data = {
          tool_name: event.tool,
          tool_use_id: event.id,
          agent: event.agent,
          codemode: event.codemode,
          tool_input: boundedHookValue(event.input),
          status: event.status,
        }
        if (event.status === "completed") data.tool_result = boundedHookValue(event.result)
        if (event.status === "error") data.tool_error = boundedHookValue(event.error, HOOKS_METADATA_LIMIT_BYTES)
        reportHookEvent("PostToolUse", event.sessionID, data)
      })
    }
    if (ctx.permission?.hook) {
      await ctx.permission.hook("evaluate", async (event) => {
        const result = await askHooks("PermissionRequest", event.sessionID, {
          agent: event.agent,
          action: event.action,
          resources: boundedHookValue(event.resources),
          metadata: boundedHookValue(event.metadata, HOOKS_METADATA_LIMIT_BYTES),
          source: boundedHookValue(event.source, HOOKS_METADATA_LIMIT_BYTES),
          effect: event.effect,
        })
        if (result.status === "failed") {
          event.effect = "deny"
          event.message = hookFailureReason(result, "PermissionRequest")
          return
        }
        const answer = result.answer
        if (!answer) return
        if (answer.effect === "allow" || answer.effect === "ask" || answer.effect === "deny") event.effect = answer.effect
        if (typeof answer.message === "string" && answer.message) event.message = answer.message
      })
    }
    if (ctx.event?.subscribe) {
      const followHookEvents = async () => {
        for await (const event of ctx.event.subscribe({ types: ["session.created", "session.deleted", "session.execution.interrupted"] })) {
          if (!shouldReportGlobalHookEvent(event)) continue
          const data = event.data && typeof event.data === "object" ? event.data : {}
          const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
          const location = data.location && typeof data.location === "object"
            ? data.location
            : event.location && typeof event.location === "object"
              ? event.location
              : null
          const directory = location && typeof location.directory === "string" && location.directory ? location.directory : undefined
          if (event.type === "session.created") {
            reportHookEvent("SessionStart", sessionID, {
              agent: data.agent,
              model: data.model,
              title: data.title,
              parent_id: data.parentID,
              project_id: data.projectID,
            }, directory)
          } else if (event.type === "session.deleted") {
            reportHookEvent("SessionEnd", sessionID, {}, directory)
          } else if (event.type === "session.execution.interrupted") {
            reportHookEvent("Interrupt", sessionID, { reason: data.reason }, directory)
          }
        }
      }
      void followHookEvents().catch(() => {})
    }`;

const pluginSource = () => `${HOOKS_PLUGIN_HELPERS}
const hooksCallback = () => {
  const base = process.env.OPENCHAMBER_AGENT_TOOL_URL
  const token = process.env.OPENCHAMBER_AGENT_TOOL_TOKEN
  if (!base || !token || !URL.canParse(base)) return null
  return { url: base, token }
}

export default {
  id: ${JSON.stringify(HOOKS_PLUGIN_ID)},
  setup: async (ctx) => {
${createHooksSetupCode({ callbackExpr: 'hooksCallback()' })}
  },
}
`;

export const HOOKS_PLUGIN = {
  directory: ['hooks', HOOKS_PLUGIN_ID],
  files: { 'package.json': PLUGIN_PACKAGE_JSON, 'index.js': pluginSource() },
} as const;

export interface HooksPluginMaterializeDependencies {
  fsPromises: Pick<typeof import('node:fs/promises'), 'mkdir' | 'writeFile'>;
  path: Pick<typeof import('node:path'), 'join'>;
  instanceDir: string;
}

export const materializeHooksPlugin = async ({ fsPromises, path, instanceDir }: HooksPluginMaterializeDependencies) => {
  const pluginDirectory = path.join(instanceDir, ...HOOKS_PLUGIN.directory);
  await fsPromises.mkdir(pluginDirectory, { recursive: true });
  for (const [name, content] of Object.entries(HOOKS_PLUGIN.files)) {
    await fsPromises.writeFile(path.join(pluginDirectory, name), content, { mode: 0o600 });
  }
  return pluginDirectory;
};
