export const HOOKS_PROMPT_CONTEXT_HELPERS = String.raw`

if (!(hookPendingContext.cancelledPrompts instanceof Map)) hookPendingContext.cancelledPrompts = new Map()
if (!(hookPendingContext.clearedPromptSessions instanceof Map)) hookPendingContext.clearedPromptSessions = new Map()
const HOOKS_MAX_CANCELLED_PROMPTS = 1000
const HOOKS_MAX_CLEARED_PROMPT_SESSIONS = 1000

const promptContextKey = (sessionID, messageID) => JSON.stringify([String(sessionID || ""), String(messageID || "")])

const removePromptEntry = (key, entry) => {
  if (!entry) return
  if (entry.bytes) {
    removeHookContextBytes(entry.bytes)
    entry.bytes = 0
  }
  if (hookPendingContext.prompts.get(key) === entry) hookPendingContext.prompts.delete(key)
}

const pruneCancelledPromptContexts = () => {
  const now = Date.now()
  for (const [key, expiresAt] of Array.from(hookPendingContext.cancelledPrompts)) {
    if (typeof expiresAt !== "number" || expiresAt <= now) hookPendingContext.cancelledPrompts.delete(key)
  }
  while (hookPendingContext.cancelledPrompts.size > HOOKS_MAX_CANCELLED_PROMPTS) {
    const oldestKey = hookPendingContext.cancelledPrompts.keys().next().value
    if (oldestKey === undefined) break
    hookPendingContext.cancelledPrompts.delete(oldestKey)
  }
}

const pruneClearedPromptSessions = () => {
  const now = Date.now()
  for (const [sessionID, expiresAt] of Array.from(hookPendingContext.clearedPromptSessions)) {
    if (typeof expiresAt !== "number" || expiresAt <= now) hookPendingContext.clearedPromptSessions.delete(sessionID)
  }
  while (hookPendingContext.clearedPromptSessions.size > HOOKS_MAX_CLEARED_PROMPT_SESSIONS) {
    const oldest = hookPendingContext.clearedPromptSessions.keys().next().value
    if (oldest === undefined) break
    hookPendingContext.clearedPromptSessions.delete(oldest)
  }
}

const promptSessionCleared = (sessionID) => {
  if (typeof sessionID !== "string" || !sessionID) return false
  const expiresAt = hookPendingContext.clearedPromptSessions.get(sessionID)
  if (typeof expiresAt !== "number") return false
  if (expiresAt <= Date.now()) {
    hookPendingContext.clearedPromptSessions.delete(sessionID)
    return false
  }
  return true
}

const markPromptSessionCleared = (sessionID) => {
  if (typeof sessionID !== "string" || !sessionID) return
  pruneClearedPromptSessions()
  hookPendingContext.clearedPromptSessions.delete(sessionID)
  hookPendingContext.clearedPromptSessions.set(sessionID, Date.now() + HOOKS_CONTEXT_TTL_MS)
  pruneClearedPromptSessions()
}

const rememberPromptContext = (sessionID, messageID, context) => {
  if (typeof sessionID !== "string" || !sessionID) return
  if (typeof messageID !== "string" || !messageID) return
  if (typeof context !== "string" || !context) return
  pruneHookPendingContext()
  pruneCancelledPromptContexts()
  pruneClearedPromptSessions()
  if (promptSessionCleared(sessionID)) return
  const key = promptContextKey(sessionID, messageID)
  if (hookPendingContext.cancelledPrompts.has(key)) return
  const text = trimHookContext(context)
  if (!text) return
  const previous = hookPendingContext.prompts.get(key)
  if (previous) removePromptEntry(key, previous)
  const bytes = hookValueBytes(text)
  const entry = {
    sessionID,
    messageID,
    context: text,
    bytes,
    order: nextHookContextOrder(),
    expiresAt: Date.now() + HOOKS_CONTEXT_TTL_MS,
  }
  hookPendingContext.prompts.set(key, entry)
  addHookContextBytes(bytes)
  enforceHookContextCaps(entry)
}

const removePromptContext = (sessionID, messageID) => {
  if (typeof sessionID !== "string" || !sessionID) return
  if (typeof messageID !== "string" || !messageID) return
  pruneHookPendingContext()
  pruneCancelledPromptContexts()
  pruneClearedPromptSessions()
  const key = promptContextKey(sessionID, messageID)
  const entry = hookPendingContext.prompts.get(key)
  if (entry) removePromptEntry(key, entry)
  hookPendingContext.cancelledPrompts.delete(key)
  hookPendingContext.cancelledPrompts.set(key, Date.now() + HOOKS_CONTEXT_TTL_MS)
  pruneCancelledPromptContexts()
}

const hasPendingPromptContext = (sessionID) => {
  if (typeof sessionID !== "string" || !sessionID) return false
  pruneHookPendingContext()
  for (const entry of hookPendingContext.prompts.values()) {
    if (entry && entry.sessionID === sessionID) return true
  }
  return false
}

const takePromptContexts = (sessionID, userMessageIDs) => {
  if (typeof sessionID !== "string" || !sessionID) return []
  if (!Array.isArray(userMessageIDs) || userMessageIDs.length === 0) return []
  const lastUserMessageID = userMessageIDs[userMessageIDs.length - 1]
  const olderUserMessageIDs = new Set(userMessageIDs.slice(0, -1))
  pruneHookPendingContext()
  pruneCancelledPromptContexts()
  pruneClearedPromptSessions()
  const matches = []
  for (const [key, entry] of Array.from(hookPendingContext.prompts)) {
    if (!entry || entry.sessionID !== sessionID) continue
    if (olderUserMessageIDs.has(entry.messageID)) {
      removePromptEntry(key, entry)
      continue
    }
    if (entry.messageID !== lastUserMessageID) continue
    matches.push({ key, entry })
  }
  matches.sort((left, right) => left.entry.order - right.entry.order)
  return matches.flatMap(({ entry }) => typeof entry.context === "string" && entry.context ? [entry.context] : [])
}

const appendPromptContextParts = (event, contexts) => {
  if (!event || !Array.isArray(event.messages) || !Array.isArray(contexts) || contexts.length === 0) return
  let index = -1
  for (let cursor = event.messages.length - 1; cursor >= 0; cursor -= 1) {
    const message = event.messages[cursor]
    if (message && message.role === "user" && Array.isArray(message.content)) {
      index = cursor
      break
    }
  }
  if (index < 0) return
  const message = event.messages[index]
  const content = message.content.slice()
  let changed = false
  for (const context of contexts) {
    if (typeof context !== "string" || !context) continue
    if (content.some((part) => part && part.type === "text" && part.text === context)) continue
    content.push({ type: "text", text: context })
    changed = true
  }
  if (!changed) return
  event.messages[index] = { ...message, content }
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

const askHooks = async (event, sessionID, data, directory, callback, inputIncomplete) => {
  if (!callback) return { status: "inactive" }
  const body = {
    event,
    directory,
    sessionID: typeof sessionID === "string" ? sessionID : undefined,
    data: data || {},
  }
  if (inputIncomplete === true) body.inputIncomplete = true
  return await callHooks(callback, body)
}

const reportHookEvent = (event, sessionID, data, directory, callback, inputIncomplete, onResult) => {
  if (!callback) return
  const body = {
    event,
    directory,
    sessionID: typeof sessionID === "string" ? sessionID : undefined,
    data: data || {},
  }
  if (inputIncomplete === true) body.inputIncomplete = true
  void callHooks(callback, body).then((result) => {
    if (typeof onResult !== "function") return
    try {
      onResult(result)
    } catch {}
  }).catch(() => undefined)
}

const startSessionStartContext = (sessionID, callback, startData, directory, inputIncomplete, onResult) => {
  if (typeof sessionID !== "string" || !sessionID || !callback) return
  const notify = (result) => {
    if (typeof onResult !== "function") return
    try {
      onResult(result)
    } catch {}
  }
  pruneHookPendingContext()
  const previous = hookPendingContext.sessions.get(sessionID)
  if (previous) {
    previous.abandoned = true
    removeSessionEntry(sessionID, previous)
  }
  if (sessionHasStepped(sessionID)) {
    const request = askHooks("SessionStart", sessionID, startData, directory, callback, inputIncomplete)
    void request.then(notify).catch(() => undefined)
    return
  }
  const now = Date.now()
  const entry = {
    epoch: sessionEpoch(sessionID),
    createdAt: now,
    expiresAt: now + HOOKS_CONTEXT_TTL_MS,
    done: false,
    context: undefined,
    bytes: 0,
    order: 0,
    abandoned: false,
    promise: undefined,
  }
  const request = askHooks("SessionStart", sessionID, startData, directory, callback, inputIncomplete)
  const promise = request.then((result) => {
    notify(result)
    if (!result || result.status !== "ok" || !result.answer) return undefined
    const raw = result.answer.additionalContext
    if (typeof raw !== "string" || !raw) return undefined
    if (entry.abandoned || hookPendingContext.sessions.get(sessionID) !== entry || sessionEpoch(sessionID) !== entry.epoch) return undefined
    const text = trimHookContext(raw)
    if (!text) return undefined
    entry.context = text
    entry.bytes = hookValueBytes(text)
    entry.order = nextHookContextOrder()
    addHookContextBytes(entry.bytes)
    enforceHookContextCaps(entry)
    return text
  }).catch(() => undefined).then((context) => {
    entry.done = true
    entry.promise = undefined
    if (!context && hookPendingContext.sessions.get(sessionID) === entry) removeSessionEntry(sessionID, entry)
    return context
  })
  entry.promise = promise
  hookPendingContext.sessions.set(sessionID, entry)
  enforceHookContextCaps(entry)
}

const takeSessionStartContext = async (sessionID) => {
  if (typeof sessionID !== "string" || !sessionID) return undefined
  pruneHookPendingContext()
  markSessionStepped(sessionID)
  const entry = hookPendingContext.sessions.get(sessionID)
  if (!entry || entry.abandoned) return undefined
  if (!entry.done && entry.promise) {
    let timerID
    const timeout = new Promise((resolve) => {
      timerID = setTimeout(() => resolve(false), HOOKS_SESSION_START_WAIT_MS)
      if (timerID && typeof timerID.unref === "function") timerID.unref()
    })
    const finished = entry.promise.then(() => true, () => true)
    const completed = await Promise.race([finished, timeout])
    if (timerID !== undefined) clearTimeout(timerID)
    if (!completed) {
      entry.abandoned = true
      if (hookPendingContext.sessions.get(sessionID) === entry) removeSessionEntry(sessionID, entry)
      return undefined
    }
  } else if (!entry.done) {
    entry.abandoned = true
    if (hookPendingContext.sessions.get(sessionID) === entry) removeSessionEntry(sessionID, entry)
    return undefined
  }
  if (hookPendingContext.sessions.get(sessionID) !== entry || entry.abandoned) return undefined
  const context = entry.context
  removeSessionEntry(sessionID, entry)
  return typeof context === "string" && context ? context : undefined
}

const HOOK_NOTICE_IMPORTANT_EVENTS = new Set([
  "UserPromptSubmit",
  "SessionStart",
  "Stop",
  "PreCompact",
  "Interrupt",
  "SessionEnd",
  "PermissionRequest",
])

const hookNoticeOutcome = (outcome) => {
  if (!outcome || typeof outcome !== "object") return null
  const status = outcome.status === "blocked" || outcome.status === "error" ? outcome.status : "ok"
  const clean = {
    hookId: typeof outcome.hookId === "string" ? outcome.hookId : "",
    hookName: typeof outcome.hookName === "string" ? outcome.hookName : "",
    scope: typeof outcome.scope === "string" ? outcome.scope : "",
    status,
  }
  if (typeof outcome.exitCode === "number" && Number.isFinite(outcome.exitCode)) clean.exitCode = outcome.exitCode
  if (outcome.timedOut === true) clean.timedOut = true
  if (status === "error" && outcome.warning === true) clean.warning = true
  if (typeof outcome.reason === "string" && outcome.reason) clean.reason = outcome.reason
  return clean
}

const hookNoticeOutcomeLine = (outcome) => {
  const name = outcome.hookName || "Hook"
  const scope = outcome.scope ? " (" + outcome.scope + ")" : ""
  const id = outcome.hookId ? " [" + outcome.hookId + "]" : ""
  const notes = []
  if (outcome.reason) notes.push(outcome.reason)
  if (outcome.timedOut === true) notes.push("timed out")
  if (typeof outcome.exitCode === "number") notes.push("exit code " + outcome.exitCode)
  const status = outcome.warning === true ? "warning" : outcome.status
  return "- " + name + scope + id + ": " + status + (notes.length > 0 ? " — " + notes.join("; ") : "")
}

const hookNoticeText = (event, status, outcomes, extra) => {
  const detail = extra && typeof extra === "object" ? extra : {}
  const problem = status === "warning"
    ? outcomes.find((outcome) => outcome.warning === true)
    : outcomes.find((outcome) => outcome.status === status && outcome.warning !== true)
      ?? outcomes.find((outcome) => outcome.status !== "ok" && outcome.warning !== true)
  const lines = ["- Event: " + event, "- Status: " + status]
  if (typeof detail.ran === "number" && outcomes.length === 0) lines.push("- Ran: " + detail.ran)
  for (const outcome of outcomes) lines.push(hookNoticeOutcomeLine(outcome))
  if (detail.reason && !(problem && problem.reason === detail.reason)) lines.push("- Reason: " + detail.reason)
  let headline
  if (status === "ok") {
    const count = outcomes.length > 0 ? outcomes.length : (typeof detail.ran === "number" ? detail.ran : 0)
    headline = "Ran " + count + " hook" + (count === 1 ? "" : "s") + " for " + event + "."
  } else if (problem) {
    const name = problem.hookName || "Hook"
    headline = name + ": " + (problem.warning === true ? "warning" : problem.status) + (problem.reason ? " — " + problem.reason : "")
  } else if (detail.denied === true) {
    headline = "Permission denied" + (detail.reason ? ": " + detail.reason : "")
  } else if (detail.reason) {
    headline = detail.reason
  } else {
    headline = "Hook " + status + " on " + event
  }
  return headline + "\n\n" + lines.join("\n")
}

const summarizeHookResult = (event, result) => {
  if (!result || typeof result !== "object" || result.status === "inactive") return null
  if (result.status === "failed") {
    const reason = hookFailureReason(result, event)
    return {
      status: "error",
      outcomes: [],
      description: "Hook failed: " + event,
      text: hookNoticeText(event, "error", [], { reason }),
    }
  }
  if (result.status !== "ok") return null
  const answer = result.answer && typeof result.answer === "object" ? result.answer : null
  if (!answer) return null
  const rawOutcomes = Array.isArray(answer.outcomes) ? answer.outcomes : []
  const outcomes = rawOutcomes.map(hookNoticeOutcome).filter(Boolean)
  const ran = typeof answer.ran === "number" && Number.isFinite(answer.ran) && answer.ran > 0 ? answer.ran : outcomes.length
  const blocking = event === "UserPromptSubmit" || event === "PreToolUse"
  const blockedReason = blocking && answer.blocked && typeof answer.blocked === "object" && typeof answer.blocked.reason === "string" && answer.blocked.reason
    ? answer.blocked.reason
    : ""
  const permissionDenied = event === "PermissionRequest" && answer.effect === "deny"
  const permissionMessage = permissionDenied && typeof answer.message === "string" && answer.message ? answer.message : ""
  const hasError = outcomes.some((outcome) => outcome.status === "error" && outcome.warning !== true)
  const hasBlocked = outcomes.some((outcome) => outcome.status === "blocked") || Boolean(blockedReason) || permissionDenied
  if (hasError || hasBlocked) {
    const status = hasError ? "error" : "blocked"
    const reason = blockedReason || permissionMessage
    return {
      status,
      outcomes,
      description: "Hook " + (status === "blocked" ? "blocked" : "failed") + ": " + event,
      text: hookNoticeText(event, status, outcomes, {
        ...(reason ? { reason } : {}),
        ...(permissionDenied ? { denied: true } : {}),
      }),
    }
  }
  if (outcomes.some((outcome) => outcome.warning === true)) {
    return {
      // Old clients understand error notices and still show an expandable diagnostic.
      status: "error",
      warning: true,
      outcomes,
      description: "Hook warning: " + event,
      text: hookNoticeText(event, "warning", outcomes, { ran }),
    }
  }
  if (!HOOK_NOTICE_IMPORTANT_EVENTS.has(event)) return null
  if (outcomes.length === 0 && ran === 0) return null
  return {
    status: "ok",
    outcomes,
    description: "Hook completed: " + event,
    text: hookNoticeText(event, "ok", outcomes, { ran }),
  }
}

const emitHookNotice = async (ctx, event, sessionID, result) => {
  try {
    if (typeof sessionID !== "string" || !sessionID) return
    if (!ctx || typeof ctx.session?.synthetic !== "function") return
    const summary = summarizeHookResult(event, result)
    if (!summary) return
    await ctx.session.synthetic({
      sessionID,
      text: summary.text,
      description: summary.description,
      metadata: {
        source: "openchamber-hooks",
        hookNotice: {
          event,
          status: summary.status,
          ...(summary.warning === true ? { warning: true } : {}),
          outcomes: summary.outcomes,
        },
      },
      resume: false,
    })
  } catch {}
}

const isHookNoticeMessage = (message) => {
  if (!message || typeof message !== "object") return false
  const metadata = message.metadata
  if (!metadata || typeof metadata !== "object") return false
  if (metadata.source !== "openchamber-hooks") return false
  return Boolean(metadata.hookNotice && typeof metadata.hookNotice === "object")
}

const filterHookNoticeMessages = (event) => {
  if (!event || !Array.isArray(event.messages)) return
  const messages = event.messages.filter((message) => !isHookNoticeMessage(message))
  if (messages.length !== event.messages.length) event.messages = messages
}

`;
