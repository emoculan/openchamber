import { SHELL_LOCATION_VARIABLES, SHELL_TARGET_OVERRIDE } from './plugin-contract.js';

export const HOOK_CONSENT_SETUP = String.raw`    const sessionGrants = new Map()
    const pendingApprovals = new Set()
    const scopedShellCalls = new Set()
    const targetOverride = ${SHELL_TARGET_OVERRIDE}
    const shellLocation = ${JSON.stringify(SHELL_LOCATION_VARIABLES)}.map(name => [name, process.env[name]])
    const redirected = env => !env?.PATH || shellLocation.some(([name, original]) => env[name] !== original) || Object.keys(env).some(name => {
      if (name === "GIT_CONFIG_NOSYSTEM" || (name === "GIT_CONFIG_GLOBAL" && env[name] === "/dev/null")) return false
      return targetOverride.test(name)
    })
    const fixedLocation = async () => {
      try {
        const tools = await ctx.tool.list()
        return !ctx.location?.workspaceID && Array.isArray(tools) && tools.length > 0 &&
          !tools.some(tool => tool.id === "cd" || tool.name === "cd")
      } catch { return false }
    }
    let shellGuard
    const guardShellReads = async () => {
      if (!ctx.shell?.hook || process.platform === "win32" || redirected(process.env)) return false
      try {
        shellGuard ??= ctx.shell.hook("create.before", invocation => {
          for (const call of scopedShellCalls) {
            if (call.command !== invocation.command) continue
            if (invocation.cwd !== call.directory || redirected(invocation.env)) {
              throw new Error("Shell target changed after approval.")
            }
          }
        })
        return Boolean(await shellGuard)
      } catch { return false }
    }
    const finishShellRead = (sessionID, id) => {
      for (const call of scopedShellCalls) {
        if (call.sessionID === sessionID && (id === undefined || call.id === id)) scopedShellCalls.delete(call)
      }
    }
    let approvalOwner
    const syncApprovalOwner = (callback) => {
      if (approvalOwner && (callback?.url !== approvalOwner.url || callback?.token !== approvalOwner.token)) {
        sessionGrants.clear()
        for (const call of pendingApprovals) call.invalid = true
      }
      approvalOwner = callback
    }
    const endHookApprovals = (sessionID, ended) => {
      finishShellRead(sessionID)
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
      if (name === "glob" || name === "grep") target = [input?.pattern, input?.include, path].filter(Boolean).join(" · ")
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
      const { createHash } = await import("node:crypto")
      const shell = /^(shell|bash)$/i.test(tool)
      const validPolicy = typeof policy === "string" && /^[a-f0-9]{64}$/.test(policy)
      const fixed = (validPolicy || shell) && await fixedLocation()
      const verified = validPolicy && fixed
      const candidate = blocked.readScope
      const matchesRead = () => {
        if (!verified || input !== event.input || !candidate?.target || candidate.target !== approvalText(candidate.target)
          || sensitiveApproval.test(candidate.target)) return false
        if (shell && ["pull-request", "workflow"].includes(candidate.kind)) {
          return /^[a-zA-Z0-9][\w-]*\/[\w][\w.-]*$/.test(candidate.target)
            && Number.isSafeInteger(candidate.number) && candidate.number > 0
        }
        if (candidate.target !== directory) return false
        if (shell) return ["git-diff", "git-log", "git-status"].includes(candidate.kind)
        return tool === "read" && candidate.kind === "source"
      }
      const readScope = matchesRead() && (!shell || await guardShellReads()) ? candidate : undefined
      const decision = readScope ? "session-read" : verified && !shell ? "session" : undefined
      const identity = readScope
        ? [decision, directory, tool, input.workdir ?? directory, readScope.kind, readScope.target, reason]
        : [scope, originalInput]
      const key = createHash("sha256").update(JSON.stringify([identity, agent, codemode, policy])).digest("hex")
      if (!current()) return null
      const apply = (remember) => {
        if (shell && readScope) scopedShellCalls.add({ sessionID, id, directory, command: input.command })
        if (!remember) return
        const grants = sessionGrants.get(sessionID) ?? new Set()
        grants.add(key)
        sessionGrants.set(sessionID, grants)
      }
      if (decision && sessionGrants.get(sessionID)?.has(key)) return { current, apply: () => apply(false) }
      let request
      let watcher
      let closed = false
      const cancel = async () => {
        try { if (request) await forms.cancel(request) } catch {}
      }
      const wait = async () => {
        const { target, reason: why } = approvalSummary(tool, input, reason, fixed ? directory : undefined)
        const purpose = shell && input === event.input ? approvalText(input?.description).trim().slice(0, 240) : ""
        const options = [{ value: "no", label: "Reject" }, { value: "onaylıyorum", label: "Allow once" }]
        const metadata = { kind: "openchamber.hook-consent", tool, target, reason: why, purpose }
        if (readScope) metadata.readScope = readScope
        if (decision) {
          const actions = { "pull-request": "pull request reads", workflow: "workflow status checks",
            "git-diff": "Git diffs", "git-log": "Git history checks", "git-status": "Git status checks",
            source: "source and documentation reads" }
          const label = readScope ? "Allow " + actions[readScope.kind] + " in " + readScope.target + " for this session"
            : "Allow this exact action for this session"
          options.push({ value: decision, label })
        }
        const literal = value => value.replace(/([\\\x60*_{}[\]()<>#+!|~])/g, "\\$1")
        const details = shell && target ? "~~~text\n" + target + "\n~~~" : literal(target)
        const form = await forms.create({
          sessionID, title: "Approval required",
          metadata,
          fields: [{ key: "approval", type: "string", required: true, custom: false,
            title: "Allow " + tool + "?",
            description: [literal(purpose), details, literal(why)].filter(Boolean).join("\n\n"),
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
            if (decision && value === decision) return { current, apply: () => apply(true) }
            return value === "onaylıyorum" ? { current, apply: () => apply(false) } : null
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
