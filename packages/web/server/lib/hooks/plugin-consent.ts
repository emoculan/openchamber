export const HOOK_CONSENT_SETUP = String.raw`    const sessionGrants = new Map()
    const pendingApprovals = new Set()
    let approvalOwner
    const syncApprovalOwner = (callback) => {
      if (approvalOwner && (callback?.url !== approvalOwner.url || callback?.token !== approvalOwner.token)) {
        sessionGrants.clear()
        for (const call of pendingApprovals) call.invalid = true
      }
      approvalOwner = callback
    }
    const endHookApprovals = (sessionID, ended) => {
      if (ended) sessionGrants.delete(sessionID)
      for (const call of pendingApprovals) if (call.sessionID === sessionID) call.invalid = true
    }
    const sensitiveApproval = /(?:bearer\s|:\/\/[^/\s"]+@|(?:password|token|secret(?:[_-]?key)?|authorization|--auth|access[_-]?key(?:[_-]?id)?|api[_-]?key|private[_-]?key|cookie)["'\s:=]|auth["']?\s*[:=]|gh[pousr]_|github_pat_|sk-[a-z0-9]{16})/i
    const approvalText = (value) => typeof value === "string"
      ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,
          char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"))
      : ""
    const approvalSummary = (tool, input, reason, directory) => {
      const name = tool.toLowerCase()
      const path = input?.filePath || input?.file_path || input?.path
      let target = path || input?.url || input?.query || input?.pattern || input?.command
      if (name === "bash" || name === "shell") {
        const cwd = input?.workdir || input?.cwd || input?.workingDirectory || directory
        target = [input?.command, cwd].filter(Boolean).join(" · ")
      }
      if (name === "glob" || name === "grep") target = [input?.pattern, path].filter(Boolean).join(" · ")
      if (name === "apply_patch") {
        const patch = input?.patchText ?? input?.patch
        if (typeof patch === "string") target = Array.from(patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm), m => m[1]).join(", ")
      }
      const legacy = " Approve once or enter “onaylıyorum” in the approval form."
      const why = typeof reason === "string" && reason.endsWith(legacy) ? reason.slice(0, -legacy.length) : reason
      let text = approvalText(why).trim()
      if (text.startsWith("{") || text.startsWith("[")) {
        try {
          const parsed = JSON.parse(text)
          text = approvalText(parsed?.reason || parsed?.message)
        } catch {}
      }
      return {
        target: approvalText(target),
        reason: text.length > 180 ? text.slice(0, 177) + "…" : text,
      }
    }
    const requestHookApproval = async (event, input, call, blocked, callback, originalInput) => {
      const { sessionID, id, tool, directory, agent, codemode } = call
      const { reason, policy } = blocked
      const forms = ctx.session?.form
      if (!forms?.create || !forms.get || !forms.cancel || !sessionID || !id) return null
      const scope = JSON.stringify({ directory, tool, input, reason })
      if (!directory || !tool || input === undefined || scope.length > 8000 || sensitiveApproval.test(scope)) return null
      const current = () => {
        const active = activeHooksCallback()
        return active && active.url === callback.url && active.token === callback.token && !call.invalid &&
          event.sessionID === sessionID && event.id === id && event.tool === tool && hooksDirectory() === directory &&
          event.agent === agent && event.codemode === codemode &&
          JSON.stringify(event.input) === originalInput && JSON.stringify({ directory, tool, input, reason }) === scope
      }
      // A session grant covers this exact operation under the same hook definitions. Never store inputs.
      const { createHash } = await import("node:crypto")
      const sessionAllowed = typeof policy === "string" && /^[a-f0-9]{64}$/.test(policy)
      const key = createHash("sha256").update(JSON.stringify([scope, originalInput, agent, codemode, policy])).digest("hex")
      if (!current()) return null
      if (sessionAllowed && sessionGrants.get(sessionID)?.has(key)) return { current }
      const remember = () => {
        const grants = sessionGrants.get(sessionID) ?? new Set()
        grants.add(key)
        sessionGrants.set(sessionID, grants)
      }
      let request
      let watcher
      let closed = false
      const cancel = async () => {
        try { if (request) await forms.cancel(request) } catch {}
      }
      const wait = async () => {
        const { target, reason: why } = approvalSummary(tool, input, reason, directory)
        const options = [{ value: "no", label: "Reject" }, { value: "onaylıyorum", label: "Allow once" }]
        if (sessionAllowed) options.push({ value: "session", label: "Allow for this session" })
        const literal = value => value.replace(/([\\\x60*_{}[\]()<>#+!|~])/g, "\\$1")
        const form = await forms.create({
          sessionID, title: "Approval required",
          metadata: { kind: "openchamber.hook-consent", tool, target, reason: why },
          fields: [{ key: "approval", type: "string", required: true, custom: false,
            title: "Allow " + tool + "?",
            description: [target, why].filter(Boolean).map(literal).join("\n\n"),
            options }],
        })
        if (!form?.id || form.sessionID !== sessionID) return null
        request = { sessionID, formID: form.id }
        if (closed) { void cancel(); return null }
        while (!closed && current()) {
          const detail = await forms.get(request)
          if (detail?.id !== form.id || detail.sessionID !== sessionID) return null
          if (detail.state?.status !== "pending") {
            if (closed || !current() || detail.state?.status !== "answered") return null
            const value = detail.state.answer?.approval
            if (sessionAllowed && value === "session") return { current, remember }
            return value === "onaylıyorum" ? { current } : null
          }
          await new Promise(resolve => setTimeout(resolve, 500))
        }
        return null
      }
      let approved
      try {
        // A stalled form read must still unblock on interruption or loss of the bridge.
        const invalidated = new Promise(resolve => {
          watcher = setInterval(() => {
            try { if (current()) return } catch {}
            resolve(null)
          }, 1000)
        })
        approved = await Promise.race([wait(), invalidated])
        return approved
      } catch { return null } finally {
        closed = true
        clearInterval(watcher)
        if (!approved) void cancel()
      }
    }`;
