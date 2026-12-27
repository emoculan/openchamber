import { HOOKS_PLUGIN_ID } from './plugin-contract.js';
import { HOOKS_PLUGIN_HELPERS } from './plugin-helpers.js';

export { HOOKS_CALLBACK_TIMEOUT_MS, HOOKS_EVENT_ROUTE, HOOKS_PLUGIN_ID } from './plugin-contract.js';
export { HOOKS_PLUGIN_HELPERS } from './plugin-helpers.js';

const PLUGIN_PACKAGE_JSON = `${JSON.stringify({
  name: HOOKS_PLUGIN_ID,
  version: '0.0.0',
  private: true,
  type: 'module',
  exports: { '.': './index.js' },
}, null, 2)}\n`;

export const createHooksSetupCode = ({ callbackExpr, isActiveExpr = 'true' }: { callbackExpr: string; isActiveExpr?: string }) => String.raw`    const hooksActive = () => Boolean(${isActiveExpr})
    const hooksDirectory = () => {
      try {
        const directory = ctx.location?.directory
        return typeof directory === "string" && directory ? directory : undefined
      } catch {
        return undefined
      }
    }
    const resolveHooksCallback = () => (${callbackExpr})
    const activeHooksCallback = () => {
      if (!hooksActive()) return null
      const callback = resolveHooksCallback()
      if (!callback || typeof callback.url !== "string" || typeof callback.token !== "string") return null
      return callback
    }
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
    const sensitiveApproval = /(?:bearer\s|:\/\/[^/\s"]+@|(?:password|token|secret(?:[_-]?key)?|authorization|--auth|access[_-]?key(?:[_-]?id)?|api[_-]?key|private[_-]?key|cookie)["'\s:=]|auth["']?\s*[:=]|gh[pousr]_|github_pat_|sk-[a-z0-9]{16})/i
    const requestHookApproval = async (event, input, epoch, reason, callback, originalInput) => {
      const { sessionID, id, tool } = event
      const forms = ctx.session?.form
      if (!forms?.create || !forms.get || !forms.cancel || !sessionID || !id) return false
      const directory = hooksDirectory()
      const scope = JSON.stringify({ directory, tool, input, reason })
      if (!directory || !tool || input === undefined || scope.length > 8000) return false
      if (sensitiveApproval.test(scope)) return false
      const display = scope.replace(/[\u202a-\u202e\u2066-\u2069]/g,
        char => "\\u" + char.charCodeAt(0).toString(16))
      const deadline = Date.now() + 120000
      const current = () => {
        const active = activeHooksCallback()
        return active && active.url === callback.url && active.token === callback.token &&
          Date.now() < deadline && sessionEpoch(sessionID) === epoch &&
          event.sessionID === sessionID && event.id === id && event.tool === tool && hooksDirectory() === directory &&
          JSON.stringify(event.input) === originalInput && JSON.stringify({ directory, tool, input, reason }) === scope
      }
      let request
      let timer
      let closed = false
      const cancel = async () => {
        try { if (request) await forms.cancel(request) } catch {}
      }
      const wait = async () => {
        if (!current()) return false
        const form = await forms.create({
          sessionID, title: "Approval required: " + tool,
          metadata: { kind: "openchamber.hook-consent", tool },
          fields: [{ key: "approval", type: "string", required: true, custom: true,
            title: "Approve this call once? (2 minutes)",
            description: "~~~json\n" + display + "\n~~~",
            options: [{ value: "no", label: "Reject" }, { value: "onaylıyorum", label: "Approve once" }] }],
        })
        if (!form?.id || form.sessionID !== sessionID) return false
        request = { sessionID, formID: form.id }
        if (closed) { void cancel(); return false }
        while (!closed && current()) {
          const detail = await forms.get(request)
          if (detail?.id !== form.id || detail.sessionID !== sessionID) return false
          if (detail.state?.status !== "pending") {
            return !closed && current() && detail.state?.status === "answered" &&
              detail.state.answer?.approval === "onaylıyorum"
          }
          await new Promise(resolve => setTimeout(resolve, 500))
        }
        return false
      }
      let approved = false
      try {
        approved = await Promise.race([wait(), new Promise(resolve => {
          timer = setTimeout(() => resolve(false), 120000)
        })])
        return approved ? current : false
      } catch { return false } finally {
        closed = true
        clearTimeout(timer)
        if (!approved) void cancel()
      }
    }
    const appendToolContext = (event, text) => {
      if (!event.result || typeof event.result !== "object") return
      const extra = { type: "text", text }
      const content = event.result.content
      if (Array.isArray(content)) {
        event.result = { ...event.result, content: [...content, extra] }
      } else if (typeof content === "string" && content) {
        event.result = { ...event.result, content: [{ type: "text", text: content }, extra] }
      } else {
        event.result = { ...event.result, content: [extra] }
      }
    }
    if (ctx.session?.hook) {
      await ctx.session.hook("prompt", async (event) => {
        const callback = activeHooksCallback()
        if (!callback) return
        const agent = await resolveHookAgent(event)
        const builder = createHookInputBuilder()
        const data = {
          agent,
          message_id: event.messageID,
          prompt: builder.field(event.prompt?.text),
          delivery: event.delivery,
          metadata: builder.field(event.metadata, HOOKS_METADATA_LIMIT_BYTES),
        }
        const incomplete = builder.isIncomplete()
        const result = await askHooks("UserPromptSubmit", event.sessionID, data, hooksDirectory(), callback, incomplete)
        await emitHookNotice(ctx, "UserPromptSubmit", event.sessionID, result)
        if (result.status === "failed") {
          throw new Error(hookFailureReason(result, "UserPromptSubmit"))
        }
        const answer = result.answer
        if (!answer) return
        if (answer.blocked && typeof answer.blocked.reason === "string" && answer.blocked.reason) {
          throw new Error(answer.blocked.reason)
        }
        if (!incomplete && typeof answer.additionalContext === "string" && answer.additionalContext) {
          rememberPromptContext(event.sessionID, event.messageID, answer.additionalContext)
        }
      })
      try {
        await ctx.session.hook("context", async (event) => {
          filterHookNoticeMessages(event)
          const sessionID = event?.sessionID
          if (!hasPendingPromptContext(sessionID)) return
          if (!Array.isArray(event?.messages)) return
          if (typeof ctx.session?.context !== "function") return
          let messages
          try {
            messages = await ctx.session.context({ sessionID })
          } catch {
            return
          }
          if (!Array.isArray(messages)) return
          const userMessageIDs = []
          for (const message of messages) {
            if (message && message.type === "user" && typeof message.id === "string" && message.id) userMessageIDs.push(message.id)
          }
          const contexts = takePromptContexts(sessionID, userMessageIDs)
          appendPromptContextParts(event, contexts)
        })
      } catch {}
      try {
        await ctx.session.hook("compaction", (event) => {
          filterHookNoticeMessages(event)
          const callback = activeHooksCallback()
          if (!callback) return
          const builder = createHookInputBuilder()
          reportHookEvent("PreCompact", event.sessionID, {
            agent: builder.field(event.agent),
            model: builder.field(event.model),
            message_count: Array.isArray(event.messages) ? event.messages.length : undefined,
          }, hooksDirectory(), callback, builder.isIncomplete(), (result) => {
            void emitHookNotice(ctx, "PreCompact", event.sessionID, result)
          })
        })
      } catch {}
      try {
        await ctx.session.hook("generate", (event) => {
          filterHookNoticeMessages(event)
        })
      } catch {}
      try {
        await ctx.session.hook("model.request", (event) => {
          const callback = activeHooksCallback()
          if (!callback) return
          const builder = createHookInputBuilder()
          reportHookEvent("ModelRequest", event.sessionID, {
            agent: builder.field(event.agent),
            kind: builder.field(event.kind, HOOKS_METADATA_LIMIT_BYTES),
            model: builder.field(event.model),
          }, hooksDirectory(), callback, builder.isIncomplete(), (result) => {
            void emitHookNotice(ctx, "ModelRequest", event.sessionID, result)
          })
        })
      } catch {}
      try {
        await ctx.session.hook("experimental.model.resolve", (event) => {
          const callback = activeHooksCallback()
          if (!callback) return
          const builder = createHookInputBuilder()
          reportHookEvent("ModelResolve", event.sessionID, {
            agent: builder.field(event.agent),
            kind: builder.field(event.kind, HOOKS_METADATA_LIMIT_BYTES),
            model: builder.field(event.model),
          }, hooksDirectory(), callback, builder.isIncomplete(), (result) => {
            void emitHookNotice(ctx, "ModelResolve", event.sessionID, result)
          })
        })
      } catch {}
      try {
        await ctx.session.hook("experimental.idle", (event) => {
          const callback = activeHooksCallback()
          if (!callback) return
          const builder = createHookInputBuilder()
          const data = {
            background: builder.field(event.background, HOOKS_METADATA_LIMIT_BYTES),
          }
          reportHookEvent("Stop", event.sessionID, data, hooksDirectory(), callback, builder.isIncomplete(), (result) => {
            void emitHookNotice(ctx, "Stop", event.sessionID, result)
          })
        })
      } catch {}
      try {
        await ctx.session.hook("experimental.step", async (event) => {
          if (event?.first !== true || !Array.isArray(event.messages)) return
          const context = await takeSessionStartContext(event?.sessionID)
          if (!context) return
          event.messages.push({
            text: context,
            metadata: { source: "openchamber-hooks", hook_event: "SessionStart" },
          })
        })
      } catch {}
    }
    if (ctx.tool?.hook) {
      await ctx.tool.hook("execute.before", async (event) => {
        const callback = activeHooksCallback()
        if (!callback) return
        const epoch = sessionEpoch(event.sessionID)
        const builder = createHookInputBuilder()
        const data = {
          tool_name: event.tool,
          tool_use_id: event.id,
          message_id: event.messageID,
          agent: event.agent,
          codemode: event.codemode,
          tool_input: builder.field(event.input),
        }
        const incomplete = builder.isIncomplete()
        const originalInput = incomplete ? undefined : JSON.stringify(event.input)
        const identity = { sessionID: event.sessionID, id: event.id, tool: event.tool, directory: hooksDirectory() }
        const result = await askHooks("PreToolUse", identity.sessionID, data, identity.directory, callback, incomplete)
        const answer = result.answer
        let approvalIsCurrent
        if (result.status === "ok" && answer?.blocked?.requiresApproval === true && !incomplete) {
          const nextInput = Object.prototype.hasOwnProperty.call(answer, "updatedInput") ? answer.updatedInput : event.input
          if (sensitiveApproval.test(answer.blocked.reason)) {
            answer.blocked = { reason: "The approval request contains sensitive data." }
          } else if (identity.sessionID === event.sessionID && identity.id === event.id &&
            identity.tool === event.tool && identity.directory === hooksDirectory()) {
            approvalIsCurrent = await requestHookApproval(event, nextInput, epoch, answer.blocked.reason, callback, originalInput)
            if (approvalIsCurrent) delete answer.blocked
          }
        }
        await emitHookNotice(ctx, "PreToolUse", identity.sessionID, result)
        // Notice delivery can yield to a disconnect, interruption or a change of input.
        if (approvalIsCurrent && !approvalIsCurrent()) throw new Error("Tool approval is no longer valid.")
        if (result.status === "failed") {
          throw new Error(hookFailureReason(result, "PreToolUse"))
        }
        if (!answer) return
        if (answer.blocked) {
          throw new Error(answer.blocked.reason || "Tool approval was not granted.")
        }
        if (incomplete) return
        if (Object.prototype.hasOwnProperty.call(answer, "updatedInput")) event.input = answer.updatedInput
        if (typeof answer.additionalContext === "string" && answer.additionalContext) {
          rememberToolContext(event.sessionID, event.id, answer.additionalContext, epoch)
        }
      })
      await ctx.tool.hook("execute.after", (event) => {
        const context = takeToolContext(event.sessionID, event.id)
        if (context && event.status === "completed") appendToolContext(event, context)
        const callback = activeHooksCallback()
        if (!callback) return
        const builder = createHookInputBuilder()
        const data = {
          tool_name: event.tool,
          tool_use_id: event.id,
          agent: event.agent,
          codemode: event.codemode,
          tool_input: builder.field(event.input),
          status: event.status,
        }
        if (event.status === "completed") data.tool_result = builder.field(event.result)
        if (event.status === "error") data.tool_error = builder.field(event.error, HOOKS_METADATA_LIMIT_BYTES)
        reportHookEvent("PostToolUse", event.sessionID, data, hooksDirectory(), callback, builder.isIncomplete(), (result) => {
          void emitHookNotice(ctx, "PostToolUse", event.sessionID, result)
        })
      })
    }
    if (ctx.permission?.hook) {
      await ctx.permission.hook("evaluate", async (event) => {
        const callback = activeHooksCallback()
        if (!callback) return
        const builder = createHookInputBuilder()
        const data = {
          agent: event.agent,
          action: event.action,
          resources: builder.field(event.resources),
          metadata: builder.field(event.metadata, HOOKS_METADATA_LIMIT_BYTES),
          source: builder.field(event.source, HOOKS_METADATA_LIMIT_BYTES),
          effect: event.effect,
        }
        const incomplete = builder.isIncomplete()
        const result = await askHooks("PermissionRequest", event.sessionID, data, hooksDirectory(), callback, incomplete)
        await emitHookNotice(ctx, "PermissionRequest", event.sessionID, result)
        if (result.status === "failed") {
          event.effect = "deny"
          event.message = hookFailureReason(result, "PermissionRequest")
          return
        }
        const answer = result.answer
        if (!answer) return
        if (incomplete) {
          if (answer.effect === "deny") {
            event.effect = "deny"
            if (typeof answer.message === "string" && answer.message) event.message = answer.message
          }
          return
        }
        if (answer.effect === "allow" || answer.effect === "ask" || answer.effect === "deny") event.effect = answer.effect
        if (typeof answer.message === "string" && answer.message) event.message = answer.message
      })
    }
    if (ctx.event?.subscribe) {
      const followHookEvents = async () => {
        for await (const event of ctx.event.subscribe({ types: ["session.created", "session.deleted", "session.execution.interrupted", "session.execution.failed", "session.inbox.cancelled"] })) {
          const data = event.data && typeof event.data === "object" ? event.data : {}
          const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
          if (event.type === "session.deleted") {
            clearHookSession(sessionID)
            markPromptSessionCleared(sessionID)
          } else if (event.type === "session.execution.interrupted" || event.type === "session.execution.failed") {
            clearHookSession(sessionID, true)
          }
          if (event.type === "session.inbox.cancelled") {
            removePromptContext(sessionID, typeof data.inboxID === "string" ? data.inboxID : undefined)
            continue
          }
          if (event.type === "session.execution.failed") continue
          const callback = activeHooksCallback()
          if (!callback) continue
          if (!shouldReportGlobalHookEvent(event)) continue
          const location = data.location && typeof data.location === "object"
            ? data.location
            : event.location && typeof event.location === "object"
              ? event.location
              : null
          const directory = location && typeof location.directory === "string" && location.directory ? location.directory : undefined
          if (event.type === "session.created") {
            const builder = createHookInputBuilder()
            const startData = {
              agent: builder.field(data.agent),
              model: builder.field(data.model),
              title: builder.field(data.title),
              parent_id: builder.field(data.parentID),
              project_id: builder.field(data.projectID),
            }
            startSessionStartContext(sessionID, callback, startData, directory || hooksDirectory(), builder.isIncomplete(), (result) => {
              void emitHookNotice(ctx, "SessionStart", sessionID, result)
            })
          } else if (event.type === "session.deleted") {
            reportHookEvent("SessionEnd", sessionID, {}, directory || hooksDirectory(), callback, false, (result) => {
              void emitHookNotice(ctx, "SessionEnd", sessionID, result)
            })
          } else if (event.type === "session.execution.interrupted") {
            const builder = createHookInputBuilder()
            reportHookEvent("Interrupt", sessionID, {
              reason: builder.field(data.reason, HOOKS_METADATA_LIMIT_BYTES),
            }, directory || hooksDirectory(), callback, builder.isIncomplete(), (result) => {
              void emitHookNotice(ctx, "Interrupt", sessionID, result)
            })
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
