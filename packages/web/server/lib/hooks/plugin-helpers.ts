import { HOOKS_CALLBACK_TIMEOUT_MS, HOOKS_EVENT_ROUTE } from './plugin-contract.js';

export const HOOKS_PLUGIN_HELPERS = String.raw`const HOOKS_EVENT_ROUTE = ${JSON.stringify(HOOKS_EVENT_ROUTE)}
const HOOKS_CALLBACK_TIMEOUT_MS = ${HOOKS_CALLBACK_TIMEOUT_MS}
const HOOKS_FIELD_LIMIT_BYTES = 262144
const HOOKS_METADATA_LIMIT_BYTES = 65536
const HOOKS_MAX_DEPTH = 12
const HOOKS_MAX_ARRAY_ITEMS = 1000
const HOOKS_CONTEXT_ENTRY_LIMIT_BYTES = 65536
const HOOKS_CONTEXT_TOTAL_LIMIT_BYTES = 524288
const HOOKS_CONTEXT_TTL_MS = 30 * 60 * 1000
const HOOKS_SESSION_EPOCH_TTL_MS = 60 * 60 * 1000
const HOOKS_SESSION_START_WAIT_MS = 1000
const HOOKS_MAX_SESSION_ENTRIES = 500
const HOOKS_MAX_TOOL_ENTRIES = 1000
const HOOKS_MAX_SESSION_EPOCHS = 2000
const HOOK_UNSERIALIZABLE_TEXT = "[unserializable]"

const hookValueBytes = (text) => {
  if (typeof Buffer !== "undefined") return Buffer.byteLength(text, "utf8")
  return new TextEncoder().encode(text).length
}

const hookJsonCodePointInfo = (text, index) => {
  const code = text.charCodeAt(index)
  if (code >= 0xd800 && code <= 0xdbff) {
    if (index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) return { length: 2, bytes: 4 }
    }
    return { length: 1, bytes: 6 }
  }
  if (code >= 0xdc00 && code <= 0xdfff) return { length: 1, bytes: 6 }
  if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d) {
    return { length: 1, bytes: 2 }
  }
  if (code < 0x20) return { length: 1, bytes: 6 }
  if (code < 0x80) return { length: 1, bytes: 1 }
  if (code < 0x800) return { length: 1, bytes: 2 }
  return { length: 1, bytes: 3 }
}

const fitHookString = (text, maxBytes) => {
  if (maxBytes < 2) return null
  const contentBudget = maxBytes - 2
  let used = 0
  let index = 0
  while (index < text.length) {
    const info = hookJsonCodePointInfo(text, index)
    if (used + info.bytes > contentBudget) break
    used += info.bytes
    index += info.length
  }
  return { value: text.slice(0, index), bytes: 2 + used, truncated: index < text.length }
}

const hookRawCodePointInfo = (text, index) => {
  const code = text.charCodeAt(index)
  if (code >= 0xd800 && code <= 0xdbff) {
    if (index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) return { length: 2, bytes: 4 }
    }
    return { length: 1, bytes: 3 }
  }
  if (code >= 0xdc00 && code <= 0xdfff) return { length: 1, bytes: 3 }
  if (code < 0x80) return { length: 1, bytes: 1 }
  if (code < 0x800) return { length: 1, bytes: 2 }
  return { length: 1, bytes: 3 }
}

const truncateRawHookString = (text, maxBytes) => {
  if (maxBytes <= 0) return ""
  let used = 0
  let index = 0
  while (index < text.length) {
    const info = hookRawCodePointInfo(text, index)
    if (used + info.bytes > maxBytes) break
    used += info.bytes
    index += info.length
  }
  return index >= text.length ? text : text.slice(0, index)
}

const hookUnserializableFit = (maxBytes) => {
  const fit = fitHookString(HOOK_UNSERIALIZABLE_TEXT, maxBytes)
  if (!fit) return null
  return { value: fit.value, bytes: fit.bytes, incomplete: true }
}

const measureHookJsonStringBytes = (text, limit) => {
  if (limit < 2) return null
  let bytes = 2
  let index = 0
  while (index < text.length) {
    const info = hookJsonCodePointInfo(text, index)
    bytes += info.bytes
    index += info.length
    if (bytes > limit) return null
  }
  return bytes
}

const measureHookJson = (value, maxBytes) => {
  const seen = new Set()
  let bytes = 0
  const visit = (current) => {
    if (typeof current === "string") {
      const size = measureHookJsonStringBytes(current, maxBytes - bytes)
      if (size === null) return false
      bytes += size
      return true
    }
    if (current === null) {
      if (bytes + 4 > maxBytes) return false
      bytes += 4
      return true
    }
    if (typeof current === "boolean") {
      const size = current ? 4 : 5
      if (bytes + size > maxBytes) return false
      bytes += size
      return true
    }
    if (typeof current === "number") {
      if (!Number.isFinite(current)) return false
      const size = String(current).length
      if (bytes + size > maxBytes) return false
      bytes += size
      return true
    }
    if (typeof current !== "object") return false
    if (seen.has(current)) return false
    seen.add(current)
    try {
      let toJSON
      try {
        toJSON = current.toJSON
      } catch {
        return false
      }
      if (typeof toJSON === "function") {
        let converted
        try {
          converted = toJSON.call(current)
        } catch {
          return false
        }
        if (converted === current) return false
        return visit(converted)
      }
      if (bytes + 2 > maxBytes) return false
      bytes += 2
      if (Array.isArray(current)) {
        const length = current.length
        for (let index = 0; index < length; index += 1) {
          if (index > 0) {
            if (bytes + 1 > maxBytes) return false
            bytes += 1
          }
          let raw
          try {
            raw = current[index]
          } catch {
            return false
          }
          if (raw === undefined) {
            if (bytes + 4 > maxBytes) return false
            bytes += 4
            continue
          }
          if (!visit(raw)) return false
        }
        return true
      }
      const keys = Object.keys(current)
      let first = true
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index]
        let raw
        try {
          raw = current[key]
        } catch {
          return false
        }
        if (raw === undefined) continue
        if (!first) {
          if (bytes + 1 > maxBytes) return false
          bytes += 1
        }
        first = false
        const keyBytes = measureHookJsonStringBytes(key, maxBytes - bytes - 1)
        if (keyBytes === null) return false
        bytes += keyBytes + 1
        if (bytes > maxBytes) return false
        if (!visit(raw)) return false
      }
      return true
    } finally {
      seen.delete(current)
    }
  }
  try {
    return visit(value) ? bytes : null
  } catch {
    return null
  }
}

const fitHookValue = (value, maxBytes, depth, seen) => {
  if (maxBytes <= 0) return null
  if (depth === 0 && value !== null && typeof value === "object") {
    const measured = measureHookJson(value, maxBytes)
    if (measured !== null) return { value, bytes: measured, incomplete: false }
  }
  if (typeof value === "string") {
    const fit = fitHookString(value, maxBytes)
    return fit ? { value: fit.value, bytes: fit.bytes, incomplete: fit.truncated } : null
  }
  if (value === null) return maxBytes >= 4 ? { value: null, bytes: 4, incomplete: false } : null
  if (typeof value === "boolean") {
    const bytes = value ? 4 : 5
    return maxBytes >= bytes ? { value, bytes, incomplete: false } : null
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return maxBytes >= 4 ? { value: null, bytes: 4, incomplete: true } : null
    const text = String(value)
    return maxBytes >= text.length ? { value, bytes: text.length, incomplete: false } : null
  }
  if (typeof value !== "object") return hookUnserializableFit(maxBytes)
  if (seen.has(value)) return hookUnserializableFit(maxBytes)
  seen.add(value)
  try {
    let toJSON
    try {
      toJSON = value.toJSON
    } catch {
      return hookUnserializableFit(maxBytes)
    }
    if (typeof toJSON === "function") {
      let converted
      try {
        converted = toJSON.call(value)
      } catch {
        return hookUnserializableFit(maxBytes)
      }
      if (converted !== value) return fitHookValue(converted, maxBytes, depth, seen)
      return hookUnserializableFit(maxBytes)
    }
    if (maxBytes < 2) return null
    if (depth >= HOOKS_MAX_DEPTH) {
      return { value: Array.isArray(value) ? [] : {}, bytes: 2, incomplete: true }
    }
    if (Array.isArray(value)) {
      const out = []
      let remaining = maxBytes - 2
      const totalLength = value.length
      const total = Math.min(totalLength, HOOKS_MAX_ARRAY_ITEMS)
      let incomplete = totalLength > total
      let count = 0
      for (let index = 0; index < total; index += 1) {
        const remainingEntries = total - index
        const fair = Math.floor(remaining / remainingEntries)
        const commaBytes = count > 0 ? 1 : 0
        const itemBudget = fair - commaBytes
        if (itemBudget < 1) {
          incomplete = true
          continue
        }
        let raw
        let readIncomplete = false
        try {
          raw = value[index]
        } catch {
          raw = undefined
          readIncomplete = true
        }
        let item = null
        if (raw === undefined && !readIncomplete) {
          item = itemBudget >= 4 ? { value: null, bytes: 4, incomplete: false } : null
        } else if (raw === undefined) {
          incomplete = true
          continue
        } else {
          item = fitHookValue(raw, itemBudget, depth + 1, seen)
        }
        if (!item) {
          incomplete = true
          continue
        }
        const addedBytes = commaBytes + item.bytes
        if (addedBytes > remaining) {
          incomplete = true
          continue
        }
        out.push(item.value)
        remaining -= addedBytes
        count += 1
        if (item.incomplete || readIncomplete) incomplete = true
      }
      return { value: out, bytes: maxBytes - remaining, incomplete }
    }
    const keys = Object.keys(value)
    const out = {}
    let remaining = maxBytes - 2
    let incomplete = false
    let count = 0
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]
      const remainingEntries = keys.length - index
      const fair = Math.floor(remaining / remainingEntries)
      const commaBytes = count > 0 ? 1 : 0
      const keyFit = fitHookString(key, fair)
      if (!keyFit || keyFit.truncated) {
        incomplete = true
        continue
      }
      const prefixBytes = commaBytes + keyFit.bytes + 1
      const itemBudget = fair - prefixBytes
      if (itemBudget < 1) {
        incomplete = true
        continue
      }
      let raw
      let readIncomplete = false
      try {
        raw = value[key]
      } catch {
        raw = undefined
        readIncomplete = true
      }
      if (raw === undefined) {
        if (readIncomplete) incomplete = true
        continue
      }
      const item = fitHookValue(raw, itemBudget, depth + 1, seen)
      if (!item) {
        incomplete = true
        continue
      }
      const addedBytes = prefixBytes + item.bytes
      if (addedBytes > remaining) {
        incomplete = true
        continue
      }
      Object.defineProperty(out, key, {
        value: item.value,
        enumerable: true,
        writable: true,
        configurable: true,
      })
      remaining -= addedBytes
      count += 1
      if (item.incomplete || readIncomplete) incomplete = true
    }
    return { value: out, bytes: maxBytes - remaining, incomplete }
  } catch {
    return hookUnserializableFit(maxBytes)
  } finally {
    seen.delete(value)
  }
}

const createHookInputBuilder = () => {
  let incomplete = false
  const field = (value, limit = HOOKS_FIELD_LIMIT_BYTES) => {
    if (value === undefined) return undefined
    const fitted = fitHookValue(value, limit, 0, new Set())
    if (!fitted) {
      incomplete = true
      return undefined
    }
    if (fitted.incomplete) incomplete = true
    return fitted.value
  }
  return { field, isIncomplete: () => incomplete }
}

const HOOKS_PENDING_CONTEXT = Symbol.for("openchamber.hooks.pendingContext")
const hookPendingContext = globalThis[HOOKS_PENDING_CONTEXT] && typeof globalThis[HOOKS_PENDING_CONTEXT] === "object"
  ? globalThis[HOOKS_PENDING_CONTEXT]
  : {}
if (!(hookPendingContext.sessions instanceof Map)) hookPendingContext.sessions = new Map()
if (!(hookPendingContext.tools instanceof Map)) hookPendingContext.tools = new Map()
if (!(hookPendingContext.sessionEpochs instanceof Map)) hookPendingContext.sessionEpochs = new Map()
if (typeof hookPendingContext.totalBytes !== "number") hookPendingContext.totalBytes = 0
if (typeof hookPendingContext.order !== "number") hookPendingContext.order = 0
globalThis[HOOKS_PENDING_CONTEXT] = hookPendingContext

const nextHookContextOrder = () => {
  hookPendingContext.order += 1
  return hookPendingContext.order
}

const addHookContextBytes = (bytes) => {
  if (typeof bytes === "number" && bytes > 0) hookPendingContext.totalBytes += bytes
}

const removeHookContextBytes = (bytes) => {
  if (typeof bytes === "number" && bytes > 0) {
    hookPendingContext.totalBytes = Math.max(0, hookPendingContext.totalBytes - bytes)
  }
}

const removeSessionEntry = (sessionID, entry) => {
  if (entry) {
    if (entry.bytes) {
      removeHookContextBytes(entry.bytes)
      entry.bytes = 0
    }
    if (hookPendingContext.sessions.get(sessionID) === entry) hookPendingContext.sessions.delete(sessionID)
  }
}

const removeToolEntry = (key, entry) => {
  if (!entry) return
  if (entry.bytes) {
    removeHookContextBytes(entry.bytes)
    entry.bytes = 0
  }
  if (hookPendingContext.tools.get(key) === entry) hookPendingContext.tools.delete(key)
}

const sessionEpoch = (sessionID) => {
  if (typeof sessionID !== "string" || !sessionID) return 0
  const info = hookPendingContext.sessionEpochs.get(sessionID)
  return info && typeof info.epoch === "number" ? info.epoch : 0
}

const capSessionEpochs = () => {
  while (hookPendingContext.sessionEpochs.size > HOOKS_MAX_SESSION_EPOCHS) {
    const oldest = hookPendingContext.sessionEpochs.keys().next().value
    if (oldest === undefined) break
    hookPendingContext.sessionEpochs.delete(oldest)
  }
}

const setSessionEpochEntry = (sessionID, info) => {
  hookPendingContext.sessionEpochs.delete(sessionID)
  hookPendingContext.sessionEpochs.set(sessionID, info)
  capSessionEpochs()
}

const bumpSessionEpoch = (sessionID) => {
  const previous = hookPendingContext.sessionEpochs.get(sessionID)
  const next = sessionEpoch(sessionID) + 1
  const info = { epoch: next, at: Date.now() }
  if (previous && typeof previous.steppedAt === "number") info.steppedAt = previous.steppedAt
  setSessionEpochEntry(sessionID, info)
  return next
}

const markSessionStepped = (sessionID) => {
  if (typeof sessionID !== "string" || !sessionID) return
  const previous = hookPendingContext.sessionEpochs.get(sessionID)
  if (previous && typeof previous.steppedAt === "number") return
  const now = Date.now()
  setSessionEpochEntry(sessionID, {
    epoch: previous && typeof previous.epoch === "number" ? previous.epoch : 0,
    at: now,
    steppedAt: now,
  })
}

const sessionHasStepped = (sessionID) => {
  if (typeof sessionID !== "string" || !sessionID) return false
  const info = hookPendingContext.sessionEpochs.get(sessionID)
  return Boolean(info && typeof info.steppedAt === "number")
}

const pruneHookPendingContext = () => {
  const now = Date.now()
  for (const [sessionID, entry] of Array.from(hookPendingContext.sessions)) {
    if (!entry || entry.expiresAt <= now) {
      if (entry) entry.abandoned = true
      removeSessionEntry(sessionID, entry)
    }
  }
  for (const [key, entry] of Array.from(hookPendingContext.tools)) {
    if (!entry || entry.expiresAt <= now) removeToolEntry(key, entry)
  }
  for (const [sessionID, info] of Array.from(hookPendingContext.sessionEpochs)) {
    if (!info || info.at + HOOKS_SESSION_EPOCH_TTL_MS <= now) hookPendingContext.sessionEpochs.delete(sessionID)
  }
  capSessionEpochs()
}

const enforceHookContextCaps = (protectedEntry) => {
  pruneHookPendingContext()
  while (hookPendingContext.totalBytes > HOOKS_CONTEXT_TOTAL_LIMIT_BYTES) {
    let oldest = null
    for (const [sessionID, entry] of hookPendingContext.sessions) {
      if (!entry || !entry.bytes || entry === protectedEntry) continue
      if (!oldest || entry.order < oldest.entry.order) oldest = { kind: "session", key: sessionID, entry }
    }
    for (const [key, entry] of hookPendingContext.tools) {
      if (!entry || !entry.bytes || entry === protectedEntry) continue
      if (!oldest || entry.order < oldest.entry.order) oldest = { kind: "tool", key, entry }
    }
    if (!oldest) break
    if (oldest.kind === "session") {
      oldest.entry.abandoned = true
      removeSessionEntry(oldest.key, oldest.entry)
    } else {
      removeToolEntry(oldest.key, oldest.entry)
    }
  }
  while (hookPendingContext.sessions.size > HOOKS_MAX_SESSION_ENTRIES) {
    const oldestKey = hookPendingContext.sessions.keys().next().value
    if (oldestKey === undefined) break
    const entry = hookPendingContext.sessions.get(oldestKey)
    if (entry) entry.abandoned = true
    removeSessionEntry(oldestKey, entry)
  }
  while (hookPendingContext.tools.size > HOOKS_MAX_TOOL_ENTRIES) {
    const oldestKey = hookPendingContext.tools.keys().next().value
    if (oldestKey === undefined) break
    removeToolEntry(oldestKey, hookPendingContext.tools.get(oldestKey))
  }
}

const clearHookSession = (sessionID) => {
  if (typeof sessionID !== "string" || !sessionID) return
  bumpSessionEpoch(sessionID)
  const entry = hookPendingContext.sessions.get(sessionID)
  if (entry) {
    entry.abandoned = true
    removeSessionEntry(sessionID, entry)
  }
  for (const [key, tool] of Array.from(hookPendingContext.tools)) {
    if (tool && tool.sessionID === sessionID) removeToolEntry(key, tool)
  }
}

const trimHookContext = (context) => {
  if (typeof context !== "string" || !context) return ""
  return truncateRawHookString(context, HOOKS_CONTEXT_ENTRY_LIMIT_BYTES)
}

const toolContextKey = (sessionID, callID) => JSON.stringify([String(sessionID || ""), String(callID || "")])

const rememberToolContext = (sessionID, callID, context, expectedEpoch) => {
  if (typeof sessionID !== "string" || !sessionID) return
  if (typeof context !== "string" || !context) return
  if (typeof expectedEpoch === "number" && sessionEpoch(sessionID) !== expectedEpoch) return
  pruneHookPendingContext()
  const text = trimHookContext(context)
  if (!text) return
  const key = toolContextKey(sessionID, callID)
  const previous = hookPendingContext.tools.get(key)
  if (previous) removeToolEntry(key, previous)
  const bytes = hookValueBytes(text)
  const entry = {
    sessionID,
    callID,
    context: text,
    bytes,
    order: nextHookContextOrder(),
    expiresAt: Date.now() + HOOKS_CONTEXT_TTL_MS,
  }
  hookPendingContext.tools.set(key, entry)
  addHookContextBytes(bytes)
  enforceHookContextCaps(entry)
}

const takeToolContext = (sessionID, callID) => {
  pruneHookPendingContext()
  const key = toolContextKey(sessionID, callID)
  const entry = hookPendingContext.tools.get(key)
  if (!entry) return undefined
  removeToolEntry(key, entry)
  return typeof entry.context === "string" && entry.context ? entry.context : undefined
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

const reportHookEvent = (event, sessionID, data, directory, callback, inputIncomplete) => {
  if (!callback) return
  const body = {
    event,
    directory,
    sessionID: typeof sessionID === "string" ? sessionID : undefined,
    data: data || {},
  }
  if (inputIncomplete === true) body.inputIncomplete = true
  void callHooks(callback, body)
}

const startSessionStartContext = (sessionID, callback, startData, directory, inputIncomplete) => {
  if (typeof sessionID !== "string" || !sessionID || !callback) return
  pruneHookPendingContext()
  const previous = hookPendingContext.sessions.get(sessionID)
  if (previous) {
    previous.abandoned = true
    removeSessionEntry(sessionID, previous)
  }
  if (sessionHasStepped(sessionID)) {
    const request = askHooks("SessionStart", sessionID, startData, directory, callback, inputIncomplete)
    void request.catch(() => undefined)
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
